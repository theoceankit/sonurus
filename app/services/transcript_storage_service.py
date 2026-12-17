import json
import sqlite3
from collections.abc import Collection
from datetime import datetime, date, timedelta

from app.models.transcript import Transcript
from app.models.segment import Segment, UNASSIGNED
from app.logger import get_logger
from app.db import search_index
from app.db.migrations import ensure_schema
from app.db.serializers import serialize_embedding, deserialize_embedding
from app.services.app_events import AppEvents, app_events
from app.services import edited_text, highlight_ranges
from app.services.highlight_ranges import Span

log = get_logger("DB")

# expected= of a note write that is not checked against the version there.
ANY_VERSION = object()
# Who wrote a note when the writer does not say.
API_WRITER = {"kind": "api", "name": None}

# The date of a recording, for t in transcriptions: when a live recording
# started, otherwise when its transcript was saved (an import, or a recording
# made before the start was kept). Every list, filter and order by date of a
# recording goes by it; the API gives it as created_at.
RECORDED_AT = "COALESCE(t.started_at, t.created_at)"


class NoteVersionConflict(Exception):
    """A note write expected a version the note no longer has. current is the
    version it has, or None when it has no note."""

    def __init__(self, current: int | None):
        super().__init__(f"the note is at version {current}")
        self.current = current


class HighlightRefused(Exception):
    """A highlight asked for words of a segment the transcript does not have."""


class PinOrderStale(Exception):
    """An order of the pinned transcripts that does not list exactly those pinned."""


class _Layout:
    """The words of a transcript in reading order: each segment (by start) with
    its id, start and words, and where its words begin in the whole."""

    def __init__(self, rows):
        self.segments = []  # (id, start, [word, ...])
        self.offset = {}  # segment id → number of its first word in the whole
        count = 0
        for seg_id, start, text in rows:
            found = [text[a:b] for a, b in highlight_ranges.words(text)]
            self.segments.append((seg_id, start, found))
            self.offset[seg_id] = count
            count += len(found)
        self.count = count

    @classmethod
    def read(cls, conn, db_id: int) -> "_Layout":
        return cls(conn.execute(
            "SELECT id, start, text FROM segments WHERE transcription_id = ? ORDER BY start, id", (db_id,)))

    def words(self) -> list[str]:
        return [word for _, _, found in self.segments for word in found]

    def at(self, segment_start: float, word: int) -> int:
        """The number in the whole of a word given by its segment and place."""
        for seg_id, start, found in self.segments:
            if start == segment_start:
                if not 0 <= word < len(found):
                    raise HighlightRefused(f"The segment at {segment_start} has no word {word}")
                return self.offset[seg_id] + word
        raise HighlightRefused(f"No segment starts at {segment_start}")

    def place(self, index: int) -> tuple[int, int]:
        """(segment id, word in it) of a word given by its number in the whole."""
        for seg_id, _, found in self.segments:
            first = self.offset[seg_id]
            if index < first + len(found):
                return seg_id, index - first
        raise IndexError(index)

    def pieces(self, span: Span) -> list[dict]:
        """A highlight as it lies in segments: the run of its words in each."""
        result = []
        for seg_id, start, found in self.segments:
            first = self.offset[seg_id]
            a, b = max(span.first, first), min(span.last, first + len(found) - 1)
            if a <= b:
                result.append({"segment_start": start, "first_word": a - first, "last_word": b - first})
        return result


class TranscriptStorageService:
    def __init__(self, db_path="speaker_memory.db", events: AppEvents | None = None):
        self.db_path = db_path
        self.events = events or app_events
        self._init_db()

    def _connect(self):
        conn = sqlite3.connect(self.db_path, timeout=30)
        conn.execute("PRAGMA foreign_keys=ON")
        return conn

    def _init_db(self):
        ensure_schema(self.db_path)

    # ── Write ─────────────────────────────────────────────────────────────────

    def save(self, transcript: Transcript, job_id: str | None = None,
             started_at: str | None = None, ended_at: str | None = None, event: dict | None = None) -> int:
        """Insert transcript + segments, set transcript.db_id. Returns new id.

        started_at, ended_at: when a live recording started and was stopped
        (local ISO time with its offset); None for an import. The recording's
        date is its start where it has one (RECORDED_AT).

        event: the snapshot of the calendar event the recording is of
        (EventLinkService.snapshot_for), linked in the same transaction.

        job_id: the queued job that made the transcript leaves the queue in
        the same transaction (jobs live in this database file too), so a
        backend that stops right after saving never runs the job again."""
        with self._connect() as conn:
            cursor = conn.execute(
                "INSERT INTO transcriptions (audio_file, language, status, created_at, title, diarized,"
                " started_at, ended_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (transcript.audio_path, transcript.language,
                 transcript.status, datetime.now().isoformat(), transcript.title, int(transcript.diarized),
                 started_at, ended_at),
            )
            db_id = cursor.lastrowid
            self._insert_segments(conn, db_id, transcript)
            search_index.index_title(conn, db_id, transcript.title, transcript.audio_path)
            if event is not None:
                self._write_event(conn, db_id, event)
            if job_id is not None:
                conn.execute("DELETE FROM transcription_jobs WHERE id = ?", (job_id,))

        log.info(f"INSERT transcriptions id={db_id} audio={transcript.audio_path}")
        log.info(f"INSERT segments {len(transcript.segments)} rows for transcription {db_id}")
        transcript.db_id = db_id
        return db_id

    def replace(self, db_id: int, transcript: Transcript, job_id: str | None = None,
                same_text: bool = False) -> bool:
        """Put a new version of a finished transcript in place of its segments:
        transcribed again, or with its speakers identified. Its segments and
        speaker matches are replaced, its language and whether it was diarized
        set; its id, title, note, opened flag, pin and creation time stay. Sets
        transcript.db_id.

        job_id: the job that made the new version leaves the queue in the same
        transaction, as with save(). False, writing nothing but that, when the
        transcript is gone.

        The new segments are unedited, and highlights are deleted. With
        same_text (speakers identified: the same text, cut where the speaker
        changes) highlights are carried over word by word to the new segments,
        and so is the job's text of an edited segment (text_auto), cut with it.
        The speakers are new either way: none of them was set by the user."""
        with self._connect() as conn:
            exists = conn.execute("SELECT 1 FROM transcriptions WHERE id = ?", (db_id,)).fetchone()
            if exists:
                old = _Layout.read(conn, db_id)
                spans = self._read_spans(conn, db_id, old) if same_text else []
                autos = dict(conn.execute(
                    "SELECT id, text_auto FROM segments WHERE transcription_id = ? AND text_auto IS NOT NULL",
                    (db_id,))) if same_text else {}
                conn.execute("DELETE FROM highlights WHERE transcription_id = ?", (db_id,))
                conn.execute("DELETE FROM segments WHERE transcription_id = ?", (db_id,))
                conn.execute("DELETE FROM speaker_matches WHERE transcription_id = ?", (db_id,))
                conn.execute("UPDATE transcriptions SET language = ?, diarized = ? WHERE id = ?",
                             (transcript.language, int(transcript.diarized), db_id))
                self._insert_segments(conn, db_id, transcript)
                if spans or autos:
                    new = _Layout.read(conn, db_id)
                    mapping = highlight_ranges.word_mapping(old.words(), new.words())
                    if spans:
                        self._write_spans(conn, db_id, new, highlight_ranges.remap(spans, mapping))
                    if autos:
                        self._carry_text_auto(conn, old, new, mapping, autos)
            if job_id is not None:
                conn.execute("DELETE FROM transcription_jobs WHERE id = ?", (job_id,))
        if not exists:
            log.info(f"Transcription {db_id} is gone: its new version is not saved")
            return False
        log.info(f"REPLACE segments of transcription {db_id}: {len(transcript.segments)} rows")
        transcript.db_id = db_id
        return True

    @staticmethod
    def _carry_text_auto(conn, old: "_Layout", new: "_Layout", mapping: list[int | None], autos: dict) -> None:
        """The job's text of each edited old segment (autos: old id → text_auto)
        onto the new segments its words went to (mapping: old word → new word),
        cut where they begin. A new segment belongs to the old one its first
        matched word came from; a piece that reads as the job wrote it is unedited."""
        source = {}  # new word → (old segment id, word in it)
        for seg_id, _, found in old.segments:
            first = old.offset[seg_id]
            for k in range(len(found)):
                if mapping[first + k] is not None:
                    source[mapping[first + k]] = (seg_id, k)
        pieces: dict[int, list[tuple[int, int, str]]] = {}  # old id → [(new id, first word in old, text)]
        for seg_id, _, found in new.segments:
            first = new.offset[seg_id]
            hit = next((source[first + k] for k in range(len(found)) if first + k in source), None)
            if hit is not None and hit[0] in autos:
                pieces.setdefault(hit[0], []).append((seg_id, hit[1], " ".join(found)))
        for old_id, parts in pieces.items():
            words = next(found for seg_id, _, found in old.segments if seg_id == old_id)
            texts = edited_text.cut(autos[old_id], words, [0] + [k for _, k, _ in parts[1:]])
            conn.executemany("UPDATE segments SET text_auto = ? WHERE id = ?", [
                (text, seg_id) for (seg_id, _, current), text in zip(parts, texts)
                if not edited_text.same_words(text, current)])

    @staticmethod
    def _insert_segments(conn, db_id: int, transcript: Transcript) -> None:
        conn.executemany(
            """INSERT INTO segments
                   (transcription_id, speaker_id, start, end, text, speaker_raw, embedding, unassigned)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            [
                (
                    db_id,
                    None if seg.unassigned else seg.speaker_resolved,
                    seg.start, seg.end, seg.text, seg.speaker_raw,
                    serialize_embedding(seg.embedding),
                    int(seg.unassigned),
                )
                for seg in transcript.segments
            ],
        )
        conn.executemany(
            "INSERT INTO speaker_matches (transcription_id, speaker_id, score) VALUES (?, ?, ?)",
            [(db_id, spk_id, float(score)) for spk_id, score in transcript.match_scores.items()],
        )

    def set_segments_speaker(self, db_id: int, ranges: list[tuple[float, float]], speaker_id: str,
                             edited: bool | Collection[float] = True) -> None:
        """Give segments, identified by their time ranges, one speaker in one transaction.
        speaker_id may be UNASSIGNED, which is a flag and never a stored id.

        edited: whether the user set the speaker (speaker_edited), for all the
        segments, or only for those starting at the given times: an undo puts
        back the marks the segments had."""
        stored_id, unassigned = (None, 1) if speaker_id == UNASSIGNED else (speaker_id, 0)
        marked = (lambda start: edited) if isinstance(edited, bool) else (lambda start: start in edited)
        with self._connect() as conn:
            conn.executemany(
                "UPDATE segments SET speaker_id = ?, unassigned = ?, speaker_edited = ? "
                "WHERE transcription_id = ? AND start = ? AND end = ?",
                [(stored_id, unassigned, int(marked(start)), db_id, start, end) for start, end in ranges],
            )
        log.info(f"UPDATE segments speaker_id={speaker_id} for {len(ranges)} segments of transcription={db_id}")

    def update_title(self, db_id: int, title: str) -> bool:
        """Set the transcript title. Returns False if the transcript does not exist."""
        with self._connect() as conn:
            updated = conn.execute(
                "UPDATE transcriptions SET title = ? WHERE id = ?", (title, db_id)
            ).rowcount
            if updated:
                (audio_file,) = conn.execute(
                    "SELECT audio_file FROM transcriptions WHERE id = ?", (db_id,)
                ).fetchone()
                search_index.index_title(conn, db_id, title, audio_file)
        if updated:
            log.info(f"UPDATE transcriptions title for id={db_id}")
        return bool(updated)

    def mark_opened(self, db_id: int) -> bool:
        """Mark the transcript as opened by the user. Returns False if it does not exist."""
        with self._connect() as conn:
            updated = conn.execute(
                "UPDATE transcriptions SET opened = 1 WHERE id = ?", (db_id,)
            ).rowcount
        return bool(updated)

    def mark_unopened(self, db_id: int) -> bool:
        """Mark the transcript as not opened yet, as the user asked. Returns False if it does not exist."""
        with self._connect() as conn:
            updated = conn.execute(
                "UPDATE transcriptions SET opened = 0 WHERE id = ?", (db_id,)
            ).rowcount
        return bool(updated)

    def set_opened_many(self, db_ids: list[int], opened: bool) -> None:
        """Mark the transcripts opened or not, as the user asked. Unknown ids are skipped."""
        with self._connect() as conn:
            conn.executemany(
                "UPDATE transcriptions SET opened = ? WHERE id = ?", [(int(opened), db_id) for db_id in db_ids]
            )

    def set_pinned_many(self, db_ids: list[int], pinned: bool) -> None:
        """Pin the transcripts or take their pins away, as the user asked. Newly
        pinned ones go on top of the pinned, in the order given; one pinned
        already keeps its place. Unknown ids are skipped."""
        with self._connect() as conn:
            if not pinned:
                conn.executemany("UPDATE transcriptions SET pin_position = NULL WHERE id = ?",
                                 [(db_id,) for db_id in db_ids])
                return
            unpinned = {row[0] for row in conn.execute("SELECT id FROM transcriptions WHERE pin_position IS NULL")}
            new = [db_id for db_id in dict.fromkeys(db_ids) if db_id in unpinned]
            top = conn.execute("SELECT MIN(pin_position) FROM transcriptions").fetchone()[0]
            first = (0 if top is None else top) - len(new)
            conn.executemany("UPDATE transcriptions SET pin_position = ? WHERE id = ?",
                             [(first + i, db_id) for i, db_id in enumerate(new)])

    def set_pin_order(self, db_ids: list[int]) -> None:
        """Set the order of the pinned transcripts, top first. db_ids must be
        exactly the pinned ones, each once (PinOrderStale otherwise): one
        deleted, pinned or unpinned since the list was read refuses it."""
        with self._connect() as conn:
            current = {row[0] for row in conn.execute("SELECT id FROM transcriptions WHERE pin_position IS NOT NULL")}
            if len(db_ids) != len(set(db_ids)) or set(db_ids) != current:
                raise PinOrderStale("The pinned recordings changed: read them again")
            conn.executemany("UPDATE transcriptions SET pin_position = ? WHERE id = ?",
                             [(i, db_id) for i, db_id in enumerate(db_ids)])

    def update_segment_text(self, db_id: int, start: float, end: float, new_text: str) -> None:
        """Highlights keep the words of the segment left as they were; changed
        and deleted words lose theirs.

        The text the job wrote stays in text_auto at the first change, and
        goes once the text is the job's again."""
        with self._connect() as conn:
            old = _Layout.read(conn, db_id)
            spans = self._read_spans(conn, db_id, old)
            conn.execute(
                "UPDATE segments SET text_auto = CASE WHEN COALESCE(text_auto, text) = ?1 THEN NULL "
                "ELSE COALESCE(text_auto, text) END, text = ?1 "
                "WHERE transcription_id = ?2 AND start = ?3 AND end = ?4",
                (new_text, db_id, start, end)
            )
            if spans:
                new = _Layout.read(conn, db_id)
                mapping = []
                for (seg_id, _, before), (_, _, after) in zip(old.segments, new.segments):
                    first = new.offset[seg_id]
                    if before == after:
                        mapping += [first + k for k in range(len(before))]
                    else:
                        mapping += [None if m is None else first + m
                                    for m in highlight_ranges.word_mapping(before, after)]
                self._write_spans(conn, db_id, new, highlight_ranges.remap(spans, mapping))
        log.info(f"Updated segment text for transcription {db_id}")

    def delete_segment(self, db_id: int, start: float, end: float) -> None:
        """Its words leave the highlights; a highlight with none left is gone."""
        with self._connect() as conn:
            old = _Layout.read(conn, db_id)
            spans = self._read_spans(conn, db_id, old)
            conn.execute("DELETE FROM highlights WHERE transcription_id = ?", (db_id,))
            conn.execute(
                "DELETE FROM segments WHERE transcription_id = ? AND start = ? AND end = ?",
                (db_id, start, end)
            )
            if spans:
                new = _Layout.read(conn, db_id)
                mapping = []
                for seg_id, _, found in old.segments:
                    first = new.offset.get(seg_id)
                    mapping += [None if first is None else first + k for k in range(len(found))]
                self._write_spans(conn, db_id, new, highlight_ranges.remap(spans, mapping))
        log.info(f"Deleted segment from transcription {db_id}")

    def delete(self, db_id: int) -> None:
        self.delete_many([db_id])

    def delete_many(self, db_ids: list[int]) -> None:
        """Delete the transcripts and their segments in one transaction: all or none."""
        with self._connect() as conn:
            for db_id in db_ids:
                conn.execute("DELETE FROM highlights WHERE transcription_id = ?", (db_id,))
                conn.execute("DELETE FROM segments WHERE transcription_id = ?", (db_id,))
                conn.execute("DELETE FROM speaker_matches WHERE transcription_id = ?", (db_id,))
                conn.execute("DELETE FROM notes WHERE transcription_id = ?", (db_id,))
                conn.execute("DELETE FROM recording_events WHERE transcription_id = ?", (db_id,))
                conn.execute("DELETE FROM transcriptions WHERE id = ?", (db_id,))
                conn.execute("DELETE FROM search_titles WHERE rowid = ?", (db_id,))
                search_index.index_note(conn, db_id, None)
        log.info(f"DELETE transcriptions ids={db_ids} and their segments")

    # ── Calendar event ────────────────────────────────────────────────────────

    _EVENT_COLUMNS = ("calendar_id", "calendar_name", "uid", "start", "end", "title", "organizer", "attendees")

    @staticmethod
    def _write_event(conn, db_id: int, event: dict) -> None:
        conn.execute(
            "INSERT OR REPLACE INTO recording_events (transcription_id, calendar_id, calendar_name, uid, start, end,"
            " title, organizer, attendees) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (db_id, event["calendar_id"], event["calendar_name"], event["uid"], event["start"], event["end"],
             event["title"], json.dumps(event["organizer"]) if event["organizer"] else None,
             json.dumps(event["attendees"])))

    def get_event(self, db_id: int) -> dict | None:
        """The snapshot of the calendar event the recording is linked to, or None."""
        with self._connect() as conn:
            row = conn.execute(
                f"SELECT {', '.join(self._EVENT_COLUMNS)} FROM recording_events WHERE transcription_id = ?",
                (db_id,)).fetchone()
        if row is None:
            return None
        event = dict(zip(self._EVENT_COLUMNS, row))
        event["organizer"] = json.loads(event["organizer"]) if event["organizer"] else None
        event["attendees"] = json.loads(event["attendees"])
        return event

    def set_event(self, db_id: int, event: dict) -> bool:
        """Link the recording to event (a snapshot), in place of any event it
        had. False if there is no such recording."""
        with self._connect() as conn:
            if conn.execute("SELECT 1 FROM transcriptions WHERE id = ?", (db_id,)).fetchone() is None:
                return False
            self._write_event(conn, db_id, event)
        log.info(f"Transcription {db_id} linked to a calendar event")
        return True

    def remove_event(self, db_id: int) -> None:
        with self._connect() as conn:
            conn.execute("DELETE FROM recording_events WHERE transcription_id = ?", (db_id,))

    # ── Notes ─────────────────────────────────────────────────────────────────

    def exists(self, db_id: int) -> bool:
        with self._connect() as conn:
            return conn.execute("SELECT 1 FROM transcriptions WHERE id = ?", (db_id,)).fetchone() is not None

    def get_note(self, db_id: int) -> dict | None:
        """The note of a transcript as {content, updated_at, version, writer}, or
        None without one. writer is None for a note written before writers were kept."""
        with self._connect() as conn:
            row = conn.execute(
                "SELECT content, updated_at, version, writer FROM notes WHERE transcription_id = ?", (db_id,)
            ).fetchone()
        if row is None:
            return None
        return {
            "content": json.loads(row[0]), "updated_at": row[1], "version": row[2],
            "writer": json.loads(row[3]) if row[3] else None,
        }

    @staticmethod
    def _check_note_version(conn, db_id: int, expected) -> None:
        if expected is ANY_VERSION:
            return
        row = conn.execute("SELECT version FROM notes WHERE transcription_id = ?", (db_id,)).fetchone()
        current = row[0] if row else None
        if current != expected:
            raise NoteVersionConflict(current)

    @staticmethod
    def _next_note_version(conn) -> int:
        conn.execute("UPDATE note_version_seq SET last = last + 1")
        return conn.execute("SELECT last FROM note_version_seq").fetchone()[0]

    def _announce_note(self, db_id: int, version: int | None, writer: dict) -> None:
        self.events.publish({"type": "note_changed", "transcript_id": db_id, "version": version, "writer": writer})

    def save_note(self, db_id: int, content: dict, *, expected=ANY_VERSION, writer: dict | None = None) -> dict | None:
        """Store the note of a transcript, replacing the one it had, and announce it.
        Returns {version, updated_at}, or None if the transcript does not exist.
        expected: the version the writer started from (None: no note), checked in
        the same transaction as the write; NoteVersionConflict if it is not the
        one there. ANY_VERSION writes without a check."""
        writer = {**API_WRITER, **(writer or {})}
        now = datetime.now().isoformat()
        with self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            if conn.execute("SELECT 1 FROM transcriptions WHERE id = ?", (db_id,)).fetchone() is None:
                return None
            self._check_note_version(conn, db_id, expected)
            version = self._next_note_version(conn)
            conn.execute(
                """INSERT INTO notes (transcription_id, content, created_at, updated_at, version, writer)
                   VALUES (?, ?, ?, ?, ?, ?)
                   ON CONFLICT(transcription_id) DO UPDATE
                   SET content = excluded.content, updated_at = excluded.updated_at,
                       version = excluded.version, writer = excluded.writer""",
                (db_id, json.dumps(content, ensure_ascii=False), now, now, version, json.dumps(writer, ensure_ascii=False)),
            )
            search_index.index_note(conn, db_id, content)
        self._announce_note(db_id, version, writer)
        return {"version": version, "updated_at": now}

    def delete_note(self, db_id: int, *, expected=ANY_VERSION, writer: dict | None = None) -> None:
        """The transcript no longer has a note; announced if it had one. expected
        as for save_note."""
        writer = {**API_WRITER, **(writer or {})}
        with self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            self._check_note_version(conn, db_id, expected)
            deleted = conn.execute("DELETE FROM notes WHERE transcription_id = ?", (db_id,)).rowcount
            search_index.index_note(conn, db_id, None)
        if deleted:
            self._announce_note(db_id, None, writer)

    def rewrite_note_mentions(self, speaker_id: str, into_id: str | None = None, name: str | None = None) -> int:
        """Make the notes follow a speaker who is gone. With into_id (a merge) every
        mention of speaker_id mentions into_id; without it (a deletion) each becomes
        plain text: name, or the label the mention kept. Notes that do not mention
        the speaker are not written. Returns the number of notes rewritten."""
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT id, transcription_id, content FROM notes WHERE instr(content, ?) > 0", (speaker_id,)
            ).fetchall()
            rewritten = 0
            for note_id, tid, content in rows:
                doc = json.loads(content)
                new_doc, changed = _rewrite_mentions(doc, speaker_id, into_id, name)
                if not changed:
                    continue
                conn.execute(
                    "UPDATE notes SET content = ? WHERE id = ?",
                    (json.dumps(new_doc, ensure_ascii=False), note_id),
                )
                if tid is not None:
                    search_index.index_note(conn, tid, new_doc)
                rewritten += 1
        if rewritten:
            log.info(f"UPDATE notes mentions of {speaker_id} → {into_id or 'text'}: {rewritten} notes")
        return rewritten

    def reindex_notes_mentioning(self, speaker_id: str) -> None:
        """Index again the notes that mention a speaker, after their name changed:
        a mention is found by the name the speaker has now."""
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT transcription_id, content FROM notes "
                "WHERE transcription_id IS NOT NULL AND instr(content, ?) > 0",
                (speaker_id,),
            ).fetchall()
            if not rows:
                return
            names = search_index.speaker_names(conn)
            for tid, content in rows:
                search_index.index_note(conn, tid, content, names)

    def unassign_speaker(self, speaker_id: str) -> dict:
        """Detach every segment of a deleted speaker: speaker_id becomes NULL and
        the segment is flagged unassigned. Returns affected segment/transcript counts."""
        with self._connect() as conn:
            segments, transcripts = conn.execute(
                "SELECT COUNT(*), COUNT(DISTINCT transcription_id) FROM segments WHERE speaker_id = ?",
                (speaker_id,),
            ).fetchone()
            conn.execute(
                "UPDATE segments SET speaker_id = NULL, unassigned = 1 WHERE speaker_id = ?",
                (speaker_id,),
            )
            conn.execute("DELETE FROM speaker_matches WHERE speaker_id = ?", (speaker_id,))
        log.info(f"UPDATE segments unassigned speaker={speaker_id}: {segments} rows in {transcripts} transcriptions")
        return {"segments": segments, "transcripts": transcripts}

    def move_speaker(self, from_id: str, to_id: str) -> dict:
        """Give every segment of from_id to to_id, in every transcript, with its
        possible matches: where both were matched in one transcript, one row stays,
        with the higher score, confirmed if either was. Returns the moved
        {segments, transcripts} counts."""
        with self._connect() as conn:
            segments, transcripts = conn.execute(
                "SELECT COUNT(*), COUNT(DISTINCT transcription_id) FROM segments WHERE speaker_id = ?",
                (from_id,),
            ).fetchone()
            conn.execute("UPDATE segments SET speaker_id = ? WHERE speaker_id = ?", (to_id, from_id))
            conn.execute(
                "INSERT INTO speaker_matches (transcription_id, speaker_id, score, confirmed) "
                "SELECT transcription_id, ?, score, confirmed FROM speaker_matches WHERE speaker_id = ? "
                "ON CONFLICT(transcription_id, speaker_id) DO UPDATE SET "
                "score = MAX(score, excluded.score), confirmed = MAX(confirmed, excluded.confirmed)",
                (to_id, from_id),
            )
            conn.execute("DELETE FROM speaker_matches WHERE speaker_id = ?", (from_id,))
        log.info(f"UPDATE segments speaker={from_id} → {to_id}: {segments} rows in {transcripts} transcriptions")
        return {"segments": segments, "transcripts": transcripts}

    def set_match_confirmed(self, db_id: int, speaker_id: str, confirmed: bool) -> bool:
        """Mark a recognized speaker as confirmed by the user in this transcript,
        or take it back. False when the speaker was not recognized there."""
        with self._connect() as conn:
            cursor = conn.execute(
                "UPDATE speaker_matches SET confirmed = ? WHERE transcription_id = ? AND speaker_id = ?",
                (int(confirmed), db_id, speaker_id),
            )
        return cursor.rowcount > 0

    def count_by_audio_file(self, audio_file: str) -> int:
        """Number of transcriptions that reference audio_file."""
        with self._connect() as conn:
            return conn.execute(
                "SELECT COUNT(*) FROM transcriptions WHERE audio_file = ?", (audio_file,)
            ).fetchone()[0]

    def audio_file(self, db_id: int) -> str | None:
        """The audio path of one transcription, without reading its segments.
        Raises ValueError for an unknown id, as load() does."""
        with self._connect() as conn:
            row = conn.execute("SELECT audio_file FROM transcriptions WHERE id = ?", (db_id,)).fetchone()
        if row is None:
            raise ValueError(f"Transcription {db_id} not found")
        return row[0]

    def audio_files(self) -> set[str]:
        """Every audio path referenced by a transcript."""
        with self._connect() as conn:
            return {r[0] for r in conn.execute("SELECT DISTINCT audio_file FROM transcriptions")}

    def clear(self) -> int:
        """Delete every transcription and segment. Returns the number of transcriptions removed."""
        with self._connect() as conn:
            count = conn.execute("SELECT COUNT(*) FROM transcriptions").fetchone()[0]
            conn.execute("DELETE FROM highlights")
            conn.execute("DELETE FROM segments")
            conn.execute("DELETE FROM speaker_matches")
            conn.execute("DELETE FROM notes")
            conn.execute("DELETE FROM recording_events")
            conn.execute("DELETE FROM transcriptions")
            search_index.clear(conn)
        log.info(f"DELETE all transcriptions ({count}) and their segments")
        return count

    # ── Highlights ────────────────────────────────────────────────────────────

    @staticmethod
    def _read_spans(conn, db_id: int, layout: _Layout) -> list[Span]:
        spans = []
        rows = conn.execute(
            "SELECT id, from_segment_id, from_word, to_segment_id, to_word, comment "
            "FROM highlights WHERE transcription_id = ?", (db_id,))
        for hid, from_seg, from_word, to_seg, to_word, comment in rows:
            if from_seg not in layout.offset or to_seg not in layout.offset:
                continue
            first, last = layout.offset[from_seg] + from_word, layout.offset[to_seg] + to_word
            if 0 <= first <= last < layout.count:
                spans.append(Span(hid, first, last, comment))
        return highlight_ranges.normalize(spans)

    @staticmethod
    def _write_spans(conn, db_id: int, layout: _Layout, spans: list[Span]) -> dict[int, int]:
        """Put spans in place of the transcript's highlights: those with an id
        keep it, new ones get one. Returns {place in spans: id}."""
        conn.execute("DELETE FROM highlights WHERE transcription_id = ?", (db_id,))
        ids = {}
        for i, span in enumerate(spans):
            from_seg, from_word = layout.place(span.first)
            to_seg, to_word = layout.place(span.last)
            cursor = conn.execute(
                "INSERT INTO highlights (id, transcription_id, from_segment_id, from_word, to_segment_id, to_word, comment) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                (span.id, db_id, from_seg, from_word, to_seg, to_word, span.comment))
            ids[i] = cursor.lastrowid if span.id is None else span.id
        return ids

    @staticmethod
    def _as_dicts(conn, db_id: int, layout: _Layout) -> list[dict]:
        return [{"id": span.id, "comment": span.comment, "pieces": layout.pieces(span)}
                for span in TranscriptStorageService._read_spans(conn, db_id, layout)]

    def highlights(self, db_id: int) -> list[dict]:
        """The highlights of a transcript in reading order: {id, comment,
        pieces: [{segment_start, first_word, last_word}]}."""
        with self._connect() as conn:
            return self._as_dicts(conn, db_id, _Layout.read(conn, db_id))

    def _change_highlights(self, db_id: int, change):
        with self._connect() as conn:
            layout = _Layout.read(conn, db_id)
            spans, result = change(layout, self._read_spans(conn, db_id, layout))
            ids = self._write_spans(conn, db_id, layout, spans)
            return self._as_dicts(conn, db_id, layout), result(spans, ids)

    def add_highlight(self, db_id: int, start: tuple[float, int], end: tuple[float, int]) -> tuple[list[dict], int]:
        """Highlight the words from start to end, each (segment start, word),
        in either order, merging the highlights they touch. Returns the
        highlights and the id of the one that covers the words.
        HighlightRefused for a word the transcript does not have."""
        def change(layout, spans):
            a, b = sorted((layout.at(*start), layout.at(*end)))
            added, _ = highlight_ranges.add(spans, a, b)

            def covering(result, ids):
                return next(ids[i] for i, span in enumerate(result) if span.first <= a <= span.last)
            return added, covering
        highlights, kept = self._change_highlights(db_id, change)
        log.info(f"Highlight {kept} in transcription {db_id}")
        return highlights, kept

    def remove_highlight_words(self, db_id: int, start: tuple[float, int], end: tuple[float, int]) -> list[dict]:
        """Take the words from start to end out of the highlights."""
        def change(layout, spans):
            a, b = sorted((layout.at(*start), layout.at(*end)))
            return highlight_ranges.remove(spans, a, b), lambda result, ids: None
        highlights, _ = self._change_highlights(db_id, change)
        log.info(f"Removed highlighted words in transcription {db_id}")
        return highlights

    def set_highlight_comment(self, db_id: int, highlight_id: int, comment: str | None) -> bool:
        """Blank clears it. False when there is no such highlight."""
        comment = comment if comment and comment.strip() else None
        with self._connect() as conn:
            changed = conn.execute(
                "UPDATE highlights SET comment = ? WHERE id = ? AND transcription_id = ?",
                (comment, highlight_id, db_id)).rowcount
        return changed > 0

    def delete_highlight(self, db_id: int, highlight_id: int) -> bool:
        """The highlight and its comment. False when there is no such highlight."""
        with self._connect() as conn:
            deleted = conn.execute(
                "DELETE FROM highlights WHERE id = ? AND transcription_id = ?", (highlight_id, db_id)).rowcount
        return deleted > 0

    # ── Read ──────────────────────────────────────────────────────────────────

    def load(self, db_id: int, with_embeddings: bool = True) -> Transcript:
        """Load a Transcript from DB by id.

        with_embeddings=False skips reading and deserialising the embedding
        BLOBs — for callers that only need text/timing/speakers.
        """
        with self._connect() as conn:
            row = conn.execute(
                "SELECT audio_file, language, status, title, diarized FROM transcriptions WHERE id = ?",
                (db_id,),
            ).fetchone()

            if not row:
                raise ValueError(f"Transcription {db_id} not found")

            audio_file, language, status, title_db, diarized = row
            log.info(f"SELECT transcriptions id={db_id}")

            emb_col = "embedding" if with_embeddings else "NULL"
            seg_rows = conn.execute(
                f"""SELECT start, end, text, speaker_raw, speaker_id, {emb_col}, unassigned,
                          speaker_edited, text_auto
                   FROM segments
                   WHERE transcription_id = ?
                   ORDER BY start""",
                (db_id,),
            ).fetchall()

        log.info(f"SELECT segments {len(seg_rows)} rows for transcription {db_id}")
        segments = [
            Segment(
                start=r[0], end=r[1], text=r[2],
                speaker_raw=r[3] or "",
                speaker_resolved=r[4],
                embedding=deserialize_embedding(r[5]),
                unassigned=bool(r[6]),
                speaker_edited=bool(r[7]),
                text_auto=r[8],
            )
            for r in seg_rows
        ]

        return Transcript(
            segments=segments,
            audio_path=audio_file,
            language=language or "",
            status=status or "draft",
            title=title_db,
            diarized=bool(diarized),
            db_id=db_id,
        )

    def speaker_matches(self, db_id: int) -> dict[str, dict]:
        """{speaker id: {score, confirmed}} of the speakers recognized from memory
        when the transcript was made."""
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT speaker_id, score, confirmed FROM speaker_matches WHERE transcription_id = ?",
                (db_id,),
            ).fetchall()
        return {spk_id: {"score": score, "confirmed": bool(confirmed)} for spk_id, score, confirmed in rows}

    def matches_of_speaker(self, speaker_id: str) -> dict[int, dict]:
        """{transcription id: {score, confirmed}} of every transcript where
        speaker_id was recognized from memory."""
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT transcription_id, score, confirmed FROM speaker_matches WHERE speaker_id = ?",
                (speaker_id,),
            ).fetchall()
        return {tid: {"score": score, "confirmed": bool(confirmed)} for tid, score, confirmed in rows}

    def list_all(self) -> list[dict]:
        """Return recording metadata for sidebar, newest first."""
        with self._connect() as conn:
            rows = conn.execute(
                f"""SELECT t.id,
                          t.audio_file,
                          t.title,
                          {RECORDED_AT},
                          t.status,
                          t.opened,
                          t.diarized,
                          t.language,
                          t.started_at,
                          t.ended_at,
                          t.pin_position,
                          COUNT(s.id) > 0                     AS has_speech,
                          MAX(s.end)                         AS duration_sec,
                          GROUP_CONCAT(DISTINCT s.speaker_id) AS speaker_ids,
                          EXISTS (SELECT 1 FROM notes n WHERE n.transcription_id = t.id) AS has_note,
                          COUNT(CASE WHEN s.speaker_edited OR s.text_auto IS NOT NULL THEN 1 END) AS edited_segments,
                          (SELECT e.title FROM recording_events e WHERE e.transcription_id = t.id) AS event_title
                   FROM transcriptions t
                   LEFT JOIN segments s ON s.transcription_id = t.id
                   GROUP BY t.id
                   ORDER BY {RECORDED_AT} DESC, t.id DESC""",
            ).fetchall()

        today     = date.today()
        yesterday = today - timedelta(days=1)
        last_week = today - timedelta(days=7)

        records = []
        for r in rows:
            (db_id, audio_file, title_db, created_at_str, status, opened, diarized, language, started_at,
             ended_at, pin_position, has_speech, duration_sec, speaker_ids_str, has_note, edited_segments,
             event_title) = r

            created = date.fromisoformat(created_at_str[:10]) if created_at_str else today
            if created == today:
                section = "Today"
            elif created == yesterday:
                section = "Yesterday"
            elif created >= last_week:
                section = "Last week"
            else:
                section = created.strftime("%b %d, %Y")

            speaker_ids = [s for s in (speaker_ids_str or "").split(",") if s]
            duration_str = _fmt_duration(duration_sec or 0)
            title = search_index.shown_title(title_db, audio_file)

            records.append({
                "id":         db_id,
                "title":      title,
                "created_at": created_at_str or "",
                "started_at": started_at,
                "ended_at":   ended_at,
                "section":    section,
                "status":     status,
                "opened":     bool(opened),
                "pinned":     pin_position,
                "has_note":   bool(has_note),
                "edited_segments": edited_segments,
                "event_title": event_title,
                "diarized":   bool(diarized),
                "has_speech": bool(has_speech),
                "language":   language or "unknown",
                "duration":   duration_str,
                "duration_sec": duration_sec or 0,
                "speakers":   speaker_ids,
            })

        return records

    def recording_speakers(self) -> dict[int, list[str]]:
        """{recording id: effective speakers of its segments, in the order they
        first speak}. Unlike list_all()["speakers"], it has the speakers
        diarization found and memory did not (no speaker_id, a raw label); it
        leaves out unassigned segments and recordings without speakers."""
        with self._connect() as conn:
            rows = conn.execute(
                """SELECT s.transcription_id, COALESCE(s.speaker_id, s.speaker_raw)
                   FROM segments s
                   JOIN transcriptions t ON t.id = s.transcription_id
                   WHERE s.unassigned = 0 AND t.diarized = 1
                   ORDER BY s.transcription_id, s.start""",
            ).fetchall()
        speakers: dict[int, list[str]] = {}
        for db_id, spk_id in rows:
            seen = speakers.setdefault(db_id, [])
            if spk_id not in seen:
                seen.append(spk_id)
        return speakers

    def recording_meta(self, db_id: int) -> dict | None:
        """{id, title, created_at, started_at, ended_at, duration_sec} of a
        recording, or None. created_at is the recording's date (RECORDED_AT).
        The title falls back to the audio file's name, as in list_all()."""
        with self._connect() as conn:
            row = conn.execute(
                f"""SELECT t.id, t.title, t.audio_file, {RECORDED_AT}, t.started_at, t.ended_at,
                          (SELECT MAX(s.end) FROM segments s WHERE s.transcription_id = t.id)
                   FROM transcriptions t WHERE t.id = ?""",
                (db_id,),
            ).fetchone()
        if row is None:
            return None
        db_id, title, audio_file, created_at, started_at, ended_at, duration = row
        return {"id": db_id, "title": search_index.shown_title(title, audio_file),
                "created_at": created_at or "", "started_at": started_at, "ended_at": ended_at,
                "duration_sec": duration or 0.0}

    def speaker_stats(self) -> dict[str, dict]:
        """Per-speaker usage across all transcripts:
        {speaker_id: {segments, transcripts, duration_sec, last_seen}}.
        Unassigned and raw-label segments (speaker_id NULL) are not counted."""
        with self._connect() as conn:
            rows = conn.execute(
                f"""SELECT s.speaker_id,
                          COUNT(*),
                          COUNT(DISTINCT s.transcription_id),
                          SUM(s.end - s.start),
                          MAX({RECORDED_AT})
                   FROM segments s
                   JOIN transcriptions t ON t.id = s.transcription_id
                   WHERE s.speaker_id IS NOT NULL
                   GROUP BY s.speaker_id""",
            ).fetchall()
        return {
            spk_id: {
                "segments": segments,
                "transcripts": transcripts,
                "duration_sec": duration or 0.0,
                "last_seen": last_seen or "",
            }
            for spk_id, segments, transcripts, duration, last_seen in rows
        }

    def transcripts_for_speaker(self, speaker_id: str) -> list[dict]:
        """Transcripts in which speaker_id speaks, newest first."""
        with self._connect() as conn:
            rows = conn.execute(
                f"""SELECT t.id, t.title, t.audio_file, {RECORDED_AT},
                          COUNT(*), SUM(s.end - s.start)
                   FROM segments s
                   JOIN transcriptions t ON t.id = s.transcription_id
                   WHERE s.speaker_id = ?
                   GROUP BY t.id
                   ORDER BY {RECORDED_AT} DESC, t.id DESC""",
                (speaker_id,),
            ).fetchall()
        return [
            {
                "id": db_id,
                "title": search_index.shown_title(title, audio_file),
                "audio_file": audio_file,
                "created_at": created_at or "",
                "segments": segments,
                "duration_sec": duration or 0.0,
            }
            for db_id, title, audio_file, created_at, segments, duration in rows
        ]

    def speaker_segments(self, speaker_id: str, transcript_id: int | None = None) -> list[dict]:
        """Segments of speaker_id with their transcript's audio file and embedding
        (optionally within one transcript) — candidates for a voice sample."""
        query = (
            "SELECT s.transcription_id, t.audio_file, s.start, s.end, s.text, s.embedding "
            "FROM segments s JOIN transcriptions t ON t.id = s.transcription_id "
            "WHERE s.speaker_id = ?"
        )
        params: tuple = (speaker_id,)
        if transcript_id is not None:
            query += " AND s.transcription_id = ?"
            params += (transcript_id,)
        with self._connect() as conn:
            rows = conn.execute(query, params).fetchall()
        return [
            {"transcription_id": tid, "audio_file": audio, "start": start, "end": end,
             "text": text, "embedding": deserialize_embedding(blob)}
            for tid, audio, start, end, text, blob in rows
        ]

    def get_embeddings_grouped_by_transcript(
        self, speaker_id: str, with_durations: bool = False, transcript_id: int | None = None,
    ) -> dict:
        """Return {transcription_id: [embeddings]} of the diarization turns the
        speaker owns, with with_durations {transcription_id: [(embedding, turn
        duration)]}; optionally within one transcript.

        Every sentence of a turn carries the turn's embedding, so the sentences
        of a transcript with the same embedding are one turn. A turn belongs to
        whoever holds more than half of its sentences' duration (unassigned
        sentences hold their share too, a tie belongs to nobody) and appears
        once, with the duration of all its sentences. A sentence moved to
        another speaker therefore does not take the voice of the person who
        said the rest of the turn.

        Used by CommitService to give each recording equal weight when averaging,
        regardless of how many segments it contains.
        """
        query = (
            "SELECT transcription_id, embedding, start, \"end\", "
            "CASE WHEN unassigned THEN NULL ELSE speaker_id END FROM segments "
            "WHERE embedding IS NOT NULL AND transcription_id IN "
            "(SELECT transcription_id FROM segments WHERE speaker_id = ?)"
        )
        params: tuple = (speaker_id,)
        if transcript_id is not None:
            query += " AND transcription_id = ?"
            params += (transcript_id,)
        with self._connect() as conn:
            rows = conn.execute(query + " ORDER BY transcription_id, start", params).fetchall()
        # (transcription_id, embedding blob) → {holder: seconds}, in order of first sentence
        turns: dict[tuple[int, bytes], dict] = {}
        for tid, blob, start, end, holder in rows:
            held = turns.setdefault((tid, blob), {})
            held[holder] = held.get(holder, 0.0) + max(0.0, end - start)
        grouped: dict[int, list] = {}
        for (tid, blob), held in turns.items():
            total = sum(held.values())
            mine = held.get(speaker_id, 0.0)
            if not (mine > total / 2 or (total == 0 and set(held) == {speaker_id})):
                continue
            emb = deserialize_embedding(blob)
            grouped.setdefault(tid, []).append((emb, total) if with_durations else emb)
        return grouped


def _fmt_duration(seconds: float) -> str:
    mins = int(seconds) // 60
    return f"{mins} min" if mins < 60 else f"{mins // 60}h {mins % 60}m"


def _rewrite_mentions(node: dict, speaker_id: str, into_id: str | None, name: str | None) -> tuple[dict, bool]:
    """A copy of a note's node with every mention of speaker_id given to into_id, or
    replaced by its name as text when into_id is None. Returns (node, changed)."""
    children = node.get("content")
    if not isinstance(children, list):
        return node, False
    changed = False
    content = []
    for child in children:
        attrs = (child.get("attrs") or {}) if isinstance(child, dict) else {}
        if isinstance(child, dict) and child.get("type") == "mention" \
                and attrs.get("kind", "speaker") == "speaker" and attrs.get("id") == speaker_id:
            changed = True
            if into_id is not None:
                content.append({**child, "attrs": {**attrs, "id": into_id}})
            else:
                text = name or attrs.get("label") or ""
                if text:
                    marks = {"marks": child["marks"]} if child.get("marks") else {}
                    content.append({"type": "text", "text": text, **marks})
            continue
        if isinstance(child, dict):
            child, inner = _rewrite_mentions(child, speaker_id, into_id, name)
            changed = changed or inner
        content.append(child)
    return ({**node, "content": content}, True) if changed else (node, False)
