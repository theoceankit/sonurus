---
sidebar_position: 6
---

# Transcript Storage Service

`TranscriptStorageService` persists transcripts and segments to SQLite and provides an API for reading and updating them.

Used in two scenarios:
- **Write** — after the transcription pipeline (`save`)
- **Read** — when opening past recordings from the sidebar (`load`, `list_all`) and when assigning speakers (`set_segments_speaker`)
- **Notes** — the note of a recording (`get_note`, `save_note`, `delete_note`)
- **Search index** — keeps the full-text index of segments, titles and notes in step with every write (see [Search index](#search-index))
- **Speakers section** — usage statistics, a speaker's transcripts and voice-sample candidates (`speaker_stats`, `transcripts_for_speaker`, `speaker_segments`), detaching a deleted speaker (`unassign_speaker`) and moving a merged one (`move_speaker`)

---

## Schema

```sql
CREATE TABLE transcriptions (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    audio_file TEXT NOT NULL,
    language   TEXT,
    status     TEXT DEFAULT 'draft',
    created_at TEXT,
    title      TEXT,
    opened     INTEGER NOT NULL DEFAULT 0,      -- 1 once the user has opened it
    started_at TEXT,                            -- a live recording: when it started
    ended_at   TEXT                             -- ... and was stopped; NULL for an import
)

CREATE TABLE segments (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    transcription_id INTEGER NOT NULL REFERENCES transcriptions(id),
    speaker_id       TEXT,
    start            REAL NOT NULL,
    end              REAL NOT NULL,
    text             TEXT NOT NULL,
    speaker_raw      TEXT,
    embedding        BLOB,
    unassigned       INTEGER NOT NULL DEFAULT 0,
    speaker_edited   INTEGER NOT NULL DEFAULT 0,                        -- the user set the speaker
    text_auto        TEXT                                               -- the job's text once the user changed it
)

CREATE INDEX idx_segments_transcription ON segments(transcription_id);
CREATE INDEX idx_segments_speaker       ON segments(speaker_id);

CREATE TABLE speaker_matches (
    transcription_id INTEGER NOT NULL,
    speaker_id       TEXT NOT NULL,
    score            REAL NOT NULL,
    confirmed        INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (transcription_id, speaker_id)
)

CREATE TABLE notes (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    transcription_id INTEGER UNIQUE,
    content          TEXT NOT NULL,
    format           INTEGER NOT NULL DEFAULT 1,
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL,
    version          INTEGER NOT NULL DEFAULT 0,
    writer           TEXT                                               -- JSON
)

CREATE TABLE note_version_seq (last INTEGER NOT NULL)                   -- one row

CREATE TABLE highlights (                                               -- see Data Models → Highlight
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    transcription_id INTEGER NOT NULL REFERENCES transcriptions(id),
    from_segment_id  INTEGER NOT NULL REFERENCES segments(id),
    from_word        INTEGER NOT NULL,                                  -- from 0 in the segment's text
    to_segment_id    INTEGER NOT NULL REFERENCES segments(id),
    to_word          INTEGER NOT NULL,                                  -- included
    comment          TEXT                                               -- NULL without one
)
```

`speaker_id` — current effective speaker ID (`speaker_resolved`, which a correction replaces), always a UUID4 or `NULL`. Updated when segments get a speaker, via `set_segments_speaker()`.

`speaker_raw` — original diarization ID (`SPEAKER_00` etc.), stored for auditing and never changed. It is never used as a speaker: `TranscriptBuilder` gives unmatched diarization speakers their own UUID (one per transcript and raw label).

`unassigned` — `1` for a segment without a speaker: its speaker was deleted (`unassign_speaker()`), or diarization gave it none (`UNKNOWN`). `speaker_id` is then `NULL`; `load()` returns `Segment.unassigned = True`. Assigning a speaker (`set_segments_speaker()`) clears it.

`speaker_edited` — `1` once the user set the segment's speaker, to someone or to no one (`set_segments_speaker()`); an undo gives back the mark the segment had. Deleting and merging speakers leave it. `text_auto` — the text the job wrote, kept from the first change of `text` (`update_segment_text()`), `NULL` while the text is the job's own. Both are `0` and `NULL` for every segment from before schema step 11 ([Data Models → Corrections by hand](../data-models.md#corrections-by-hand)).

`status` — transcript status: `'draft'` immediately after the pipeline.

`diarized` — `0` for a recording transcribed without looking for speakers, `1` for all others.

`embedding` — per-segment pyannote embedding blob (float32). Used by `CommitService` after load.

`speaker_matches` — one row per speaker that `resolve()` recognized from memory when the transcript was made: `score` is the similarity of the match, `confirmed` is `1` once the user confirmed the speaker as a possible match. Speakers assigned by hand have no row, and nothing else writes one, so the similarity is never worked out again later (by then the profile contains this recording).

`search_segments`, `search_titles`, `search_notes` — the full-text search index, see [Search index](#search-index).

`notes` — the note of a recording: `content` is the editor's document as JSON (see [Note](../data-models.md#note)), `format` its version. At most one note per transcript. A note has its own `id` and `transcription_id` may be `NULL`, so a note can exist before its transcript does; today every note has a transcript. An empty note has no row.

---

## Search index

Three SQLite FTS5 tables (`app/db/search_index.py`), read by [SearchService](SearchService.md):

```sql
CREATE VIRTUAL TABLE search_segments USING fts5(text, tokenize='unicode61');            -- rowid = segments.id
CREATE VIRTUAL TABLE search_titles   USING fts5(text, shown UNINDEXED, tokenize='unicode61');  -- rowid = transcriptions.id
CREATE VIRTUAL TABLE search_notes    USING fts5(text, shown UNINDEXED,
                                                transcription_id UNINDEXED, block UNINDEXED,
                                                tokenize='unicode61');                 -- one row per block of a note
```

`text` is what is searched, with Ё written as Е (`normalize()`), so that one finds the other; `shown` is the text as it is. Both have the same length, so a position found in one holds in the other. The `unicode61` tokenizer ignores case, Cyrillic included.

- **Segments** are kept by triggers on `segments` (`AFTER INSERT`, `AFTER UPDATE OF text`, `AFTER DELETE`), whoever writes them: the pipeline's `save()`, a text edit, a deleted segment or recording. A segment's speaker is not indexed; search reads it from `segments`.
- **Titles** hold the title a recording shows: its own, or the audio file's name without the extension. Written by `save()` and `update_title()`, removed by `delete()`.
- **Notes** hold one row per text block (paragraph, heading, the paragraph of a list item or quote), as `app/services/note_text.py` reads the document: a speaker mention is the speaker's display name now (from `speaker_names` in the same database; the mention's `label` without one), a person mention its label, a timecode `[12:34]`. Written by `save_note()`, `rewrite_note_mentions()` and `reindex_notes_mentioning()`, removed by `delete_note()` and `delete()`.
- `clear()` empties all three. A database of a release before the index (0.3.2 and earlier) gets them filled from the data already stored when it is brought up (`rebuild()`, about 2 s for 1000 hours of recordings); a step that ran again after a crash replaces what it left.

---

## Methods

### `save(transcript, job_id=None, started_at=None, ended_at=None, event=None) → int`

Inserts a row into `transcriptions` (`created_at` = now; `started_at`, `ended_at` as given: the job of a live recording passes when it started and was stopped, an import passes none), all segments into `segments` (an `unassigned` segment is stored with `speaker_id = NULL`), `transcript.match_scores` into `speaker_matches`, the title into the search index and `event`, the snapshot of the calendar event a live recording was made in, into `recording_events` ([EventLinkService](./EventLinkService.md)). Sets `transcript.db_id`. Returns the new `id`.

With `job_id`, the queued job that made the transcript is deleted from `transcription_jobs` in the same transaction (jobs live in the same database file, [Transcription Queue](./TranscriptionQueue.md)). A transcript and its job never exist together: a backend that stops right after saving does not run the job again, and a save that fails keeps the job.

```python
db_id = TranscriptStorageService().save(transcript, job_id=job["id"])
```

**`speaker_id` logic per segment:**
```python
None if seg.unassigned else seg.speaker_resolved
```

---

### `replace(db_id, transcript, job_id=None, same_text=False) → bool`

A new version of a finished recording (transcribed again, or its speakers identified). In one transaction: its segments and speaker matches are deleted and the new ones inserted, `language` and `diarized` set, and the job `job_id` deleted. The new segments are unedited and its highlights are deleted; with `same_text` (speakers identified, the text kept) the highlights follow their words to the new segments, and so does the job's text of an edited segment (`text_auto`), cut with it. None of the new speakers is marked `speaker_edited`. The row in `transcriptions` stays: id, title, note, opened flag, creation time and when the recording started and ended. The search index follows the segments by its triggers. Sets `transcript.db_id`. `False`, deleting only the job, when the recording is gone.

---

### `load(db_id, with_embeddings=True) → Transcript`

Loads a `Transcript` from the database by ID. Segments are ordered by ascending `start`.

`with_embeddings=False` does not read the embedding BLOBs (`segment.embedding` is `None`). API endpoints use it, since they need only text, timing and speaker IDs; `CommitService` reads embeddings with `get_embeddings_grouped_by_transcript()`.

```python
transcript = TranscriptStorageService().load(42)
```

---

### `list_all() → list[dict]`

Returns metadata for all transcripts for the sidebar, sorted by the date of the recording (newest first). That date, `RECORDED_AT` = `COALESCE(t.started_at, t.created_at)`, is when a live recording started and otherwise when the transcript was saved; it is the item's `created_at` and gives its `section`. `recording_meta()`, `speaker_stats()` (`last_seen`), `transcripts_for_speaker()` and [SearchService](./SearchService.md) date recordings by it too.

Each item:

```python
{
    "id":       42,
    "title":    "output",          # filename without extension
    "created_at": "2026-12-09T15:30:00+01:00",  # the recording's date
    "started_at": "2026-12-09T15:30:00+01:00",  # a live recording's start, or None
    "ended_at":   "2026-12-09T16:05:12+01:00",  # ... and its stop, or None
    "section":  "Today",           # "Today" | "Yesterday" | "Last week" | "May 01, 2026"
    "status":   "draft",
    "opened":   False,             # True once the user has opened it
    "has_note": False,             # True when the recording has a note
    "duration": "12 min",          # or "1h 5m"
    "speakers": ["spk_abc", "spk_def"]
}
```

---

### `set_segments_speaker(db_id, ranges, speaker_id, edited=True)`

Gives the segments identified by their `(start, end)` ranges one speaker, in one transaction, and clears their `unassigned` flag. With `speaker_id = UNASSIGNED` (`app.models.segment`) it sets the flag and stores no id. `edited` sets `speaker_edited`: `True` or `False` for all of them, or a collection of starts, marked and the others not, which the undo uses to give back the marks. Feeds `POST /transcripts/{id}/speaker-assignments` and its undo.

```python
TranscriptStorageService().set_segments_speaker(42, [(12.4, 17.8), (17.8, 20.1)], "spk_new")
```

---

### `update_title(db_id, title) → bool`

Sets `transcriptions.title` and indexes it for search. Returns `False` if no transcript has that id. Feeds `PATCH /transcripts/{id}`.

---

### `mark_opened(db_id) → bool`

Sets `transcriptions.opened`. Returns `False` if no transcript has that id. Feeds `POST /transcripts/{id}/opened`; `load()` never sets it.

---

### `mark_unopened(db_id) → bool`

Clears `transcriptions.opened`, so the transcript is listed as new again. Returns `False` if no transcript has that id. Feeds `DELETE /transcripts/{id}/opened`.

---

### `speaker_matches(db_id) → dict[str, dict]`

`{speaker_id: {"score": float, "confirmed": bool}}` of the transcript's `speaker_matches` rows. Feeds the possible matches of `GET /transcripts/{id}/speaker-candidates`.

---

### `matches_of_speaker(speaker_id) → dict[int, dict]`

`{transcription_id: {"score": float, "confirmed": bool}}` of the speaker's `speaker_matches` rows in every transcript. `CommitService` leaves the unconfirmed possible matches among them out of the speaker's profile.

---

### `set_match_confirmed(db_id, speaker_id, confirmed) → bool`

Sets or clears `speaker_matches.confirmed`. Returns `False` if the speaker has no row in that transcript. Called by `CommitService.confirm_match()` for `POST` and `DELETE /transcripts/{id}/possible-matches/{speaker_id}/confirmed`.

---

### `update_segment_text(db_id, start, end, new_text)`

Updates the text for a single segment identified by its time range. In the same transaction its highlights keep the words left as they were and lose changed and deleted ones ([Highlight](../data-models.md#highlight)). The first change keeps the job's text in `text_auto`; a text changed back to it clears it.

---

### `delete_segment(db_id, start, end)`

Deletes a single segment identified by its time range, and its words from the highlights.

---

### `highlights(db_id) → list[dict]`

The highlights of a transcript in reading order: `{"id", "comment", "pieces": [{"segment_start", "first_word", "last_word"}]}`, as `GET /transcripts/{id}/highlights` gives them.

---

### `add_highlight(db_id, start, end) → (list[dict], int)`

Highlights the words from `start` to `end`, each `(segment start, word)`, in either order, merging what they overlap or touch. Returns the highlights and the id of the one that covers the words. `HighlightRefused` for a segment or word the transcript does not have.

---

### `remove_highlight_words(db_id, start, end) → list[dict]`

Takes the words from `start` to `end` out of the highlights and returns them.

---

### `set_highlight_comment(db_id, highlight_id, comment) → bool`

Sets the comment; `None` or blank clears it. `False` for an unknown highlight.

---

### `delete_highlight(db_id, highlight_id) → bool`

Deletes a highlight and its comment. `False` for an unknown highlight.

---

### `get_note(db_id) → dict | None`

The note of a transcript as `{"content": dict, "updated_at": str, "version": int, "writer": dict | None}`, or `None` when it has none. `writer` is `{"kind": "editor" | "mcp" | "api", "name": str | None}`, `None` for a note written before schema v12.

---

### `save_note(db_id, content, *, expected=ANY_VERSION, writer=None) → dict | None`

Stores the editor's document as the transcript's note, replacing the one it had (`updated_at` changes, `created_at` stays), indexes its blocks for search and returns `{"version", "updated_at"}`; `None` if the transcript does not exist. Every write takes the next number of `note_version_seq`, one counter for all notes, so a version never comes back, also after a note is deleted and written again. `writer` defaults to `{"kind": "api", "name": None}`.

`expected` is the version the writer started from, `None` for no note. It is checked in the same `BEGIN IMMEDIATE` transaction as the write: a note at another version raises `NoteVersionConflict` with `current`, the version it has (`None`: no note), and nothing is written. `ANY_VERSION` writes without a check.

After the commit it publishes `{"type": "note_changed", "transcript_id", "version", "writer"}` on its `AppEvents` (the app's [bus](AppEvents.md) unless one is given to the constructor).

---

### `delete_note(db_id, *, expected=ANY_VERSION, writer=None)`

Deletes the transcript's note, if it has one, and its blocks in the search index. `expected` as for `save_note()`. A note deleted is announced as `note_changed` with `version` `None`; deleting no note announces nothing.

---

### `reindex_notes_mentioning(speaker_id)`

Indexes again the notes that mention a speaker, so that a mention is found by the name the speaker has now. Called after a speaker's name changes (`PATCH /speakers/{id}`) and by `CommitService.merge_speaker()` for the speaker kept, who may take the merged one's name.

---

### `delete(db_id)`

Deletes a transcription, all its segments and highlights, its `speaker_matches` rows, its note and its calendar event, and everything of it in the search index.

---

### `get_event(db_id)`, `set_event(db_id, event) → bool`, `remove_event(db_id)`

The row of `recording_events`: the snapshot of the calendar event the recording is linked to, read, written in place of the one it had (`False` for an unknown recording) and deleted. Used by [EventLinkService](./EventLinkService.md); `list_all()` gives its title as `event_title`.

---

### `audio_file(db_id) → str | None`

The audio path of one transcription, read without its segments; `ValueError` for an unknown id, as `load()`. `GET /transcripts/{id}/audio` and `GET /transcripts/{id}/waveform` use it.

---

### `count_by_audio_file(audio_file) → int`

Number of transcriptions whose `audio_file` equals the given path. `DELETE /transcripts/{id}` uses it to delete a live recording only once no transcript references it.

---

### `clear() → int`

Deletes every transcription, segment, highlight, `speaker_matches` row, note, calendar event and search index row in one transaction and returns the number of transcriptions removed. Schema tables are kept. Used only by `POST /data/reset`.

---

### `unassign_speaker(speaker_id) → dict`

Detaches every segment of a deleted speaker: `speaker_id = NULL`, `unassigned = 1`, and deletes their `speaker_matches` rows. Returns `{"segments": n, "transcripts": m}`. Called by `CommitService.delete_speaker()`.

---

### `move_speaker(from_id, to_id) → dict`

Gives every segment of `from_id` to `to_id`, in every transcript, and its `speaker_matches` rows with them. Where both speakers were matched in one transcript, one row stays: the higher score, confirmed if either was. One transaction. Returns the moved `{"segments": n, "transcripts": m}`. Called by `CommitService.merge_speaker()`.

---

### `recording_speakers() → dict[int, list[str]]`

`{recording id: its effective speakers in the order they first speak}` in one query: `speaker_id`, else the raw label of diarization (`COALESCE(speaker_id, speaker_raw)`), so that voices memory did not match count too. Unassigned segments and recordings without speakers (`diarized = 0`) are left out. Feeds the MCP tool `list_recordings`.

---

### `recording_meta(db_id) → dict | None`

`{id, title, created_at, started_at, ended_at, duration_sec}` of one recording, or `None` (`created_at` is its date, as in `list_all()`); the title falls back to the name of the audio file, as in `list_all()`, and the length is the end of the last segment. Feeds the MCP tool `get_transcript`.

---

### `speaker_stats() → dict[str, dict]`

`{speaker_id: {segments, transcripts, duration_sec, last_seen}}` over all transcripts in one query; unassigned segments are not counted. Feeds `GET /speakers`.

---

### `transcripts_for_speaker(speaker_id) → list[dict]`

Transcripts in which the speaker has segments, newest recording first: `id`, `title`, `created_at` (the recording's date), `segments`, `duration_sec`. Feeds `GET /speakers/{id}/transcripts`.

---

### `speaker_segments(speaker_id, transcript_id=None) → list[dict]`

The speaker's segments with their transcript's `audio_file` and `embedding`, optionally within one transcript — the candidates `pick_voice_sample()` chooses from for `GET /speakers/{id}/sample` and `GET /transcripts/{id}/speaker-candidates`.

---

### `get_embeddings_grouped_by_transcript(spk_id, with_durations=False, transcript_id=None) → dict[int, list]`

Returns the embeddings of the diarization turns a speaker owns, grouped by transcription id, optionally within one transcript; with `with_durations` as `(embedding, turn duration)` pairs. The sentences of a transcript with the same embedding are one turn. A turn is owned by whoever holds more than half of its sentences' duration (unassigned sentences hold their share, a tie is owned by nobody) and appears once, with the duration of all its sentences. Used by `CommitService._avg_from_db()` to recompute speaker embeddings from scratch with equal weight per recording, and for a speaker's voice in `GET /transcripts/{id}/speaker-candidates`.

---

### `_init_db()`

Brings the database to the schema (`ensure_schema()`, [Database schema](../data-models.md#database-schema)); the service makes no table itself. A database of a release before the single chain gets what its release lacked: `transcriptions.opened`, set on every transcript that existed before it so that a library does not show as new all at once; `speaker_matches`, empty for transcripts that existed before it; `notes`; `transcriptions.diarized`; the search index, filled from the data already stored; note versions, numbered by note id.

---

## Position in the pipeline

```
queue worker (transcription_job.run_job)
    ↓
TranscriptStorageService.save(transcript, job_id)   ← write after pipeline; the job leaves the queue

GET /transcripts (router)
    ↓
TranscriptStorageService.list_all()                 ← read for sidebar

GET /transcripts/{id} (router)
    ↓
TranscriptStorageService.load(db_id)                ← read when opening a recording

POST /transcripts/{id}/speaker-assignments (router)
    ↓
TranscriptStorageService.set_segments_speaker()     ← assign a speaker
```
