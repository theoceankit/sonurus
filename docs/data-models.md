---
sidebar_position: 3
---

# Data Models

Two dataclasses — `Transcript` and `Segment` — are the central data structures of the system. They are created in `TranscriptBuilder`, passed through the entire pipeline, and read during commit and save.

---

## Transcript

```python
@dataclass
class Transcript:
    segments: List[Segment] = field(default_factory=list)
    audio_path: str = ""
    language: str = ""
    status: str = "draft"
    title: str | None = None
    match_scores: dict[str, float] = field(default_factory=dict)
    db_id: int | None = None  # set by TranscriptStorageService.save()
```

| Field | Type | Description |
|---|---|---|
| `segments` | `List[Segment]` | Ordered list of transcript segments |
| `audio_path` | `str` | Path to the source audio file |
| `language` | `str` | Language detected by WhisperX (e.g. `"en"`) |
| `status` | `str` | Object status (`"draft"` by default) |
| `title` | `str \| None` | Title given by the user or the queue job |
| `match_scores` | `dict[str, float]` | `{speaker id: similarity}` of the speakers `resolve_with_scores()` recognized from memory; saved to `speaker_matches` for possible matches |
| `db_id` | `int \| None` | Database row ID, set after `save()` |

---

## Segment

```python
@dataclass
class Segment:
    start: float
    end: float
    text: str
    speaker_raw: str
    speaker_resolved: Optional[str] = None
    embedding: Any = field(default=None, compare=False, repr=False)
    unassigned: bool = False
    speaker_edited: bool = False
    text_auto: Optional[str] = None
```

| Field | Type | Description |
|---|---|---|
| `start` | `float` | Segment start, seconds |
| `end` | `float` | Segment end, seconds |
| `text` | `str` | Segment text from Whisper: a sentence, or the part of a sentence one speaker said (see [TranscriptBuilder](services/TranscriptBuilder.md#splitting-at-a-speaker-change)) |
| `speaker_raw` | `str` | Raw diarization ID (`SPEAKER_00`, …) |
| `speaker_resolved` | `str \| None` | The speaker (UUID4): matched against memory, or the user's correction, which replaces it |
| `embedding` | `np.ndarray \| None` | Per-segment speaker embedding (WeSpeaker ResNet34-LM, 256 values) |
| `unassigned` | `bool` | The segment's speaker was deleted: it has no speaker until the user assigns one |
| `speaker_edited` | `bool` | The user set the segment's speaker (see [Corrections by hand](#corrections-by-hand)) |
| `text_auto` | `str \| None` | The text the job wrote, kept once the user changed it; `None` while `text` is the job's own. `text_edited` is true when it is set |

### Corrections by hand

What the user corrected is told apart from what a job made, segment by segment (`segments.speaker_edited`, `segments.text_auto`, schema step 11):

- A speaker assignment marks its segments `speaker_edited`, to a speaker or to no one. Its undo gives each segment back the mark it had before (`edited_segment_starts`). Merging two speakers and deleting one leave the marks: they change who a speaker is, not which speaker the user gave a segment.
- The first change of a segment's text keeps the job's text in `text_auto`; later changes keep it as it is, and a text changed back to it clears it.
- A recording transcribed again starts unedited. With its speakers identified the text stays, cut where a speaker changes: the job's text of an edited segment is cut with it, each piece keeping the part its words came from, and a piece that reads as the job wrote it is unedited. None of its speakers is marked: they are new.
- Corrections made before the app kept them count as unedited.

The marks change nothing the app does with a segment: its effective speaker, speaker memory, search and export read it as before. `GET /transcripts/{id}` shows them per segment and `GET /transcripts` counts the edited segments of each recording, which Transcribe again says go with the old version. Carrying corrections over to the new version of a recording transcribed again is not done.

### Transcript without diarization

`Transcript.diarized` (`transcriptions.diarized`, `1` for every transcript from before the flag) is `false` when the job did not look for speakers. Its segments are stored unassigned, with no speaker and no embedding, so it never reaches speaker memory. The flag is what tells it from a recording whose speakers were all deleted.

### A new version of a transcript

A finished recording can get a new version from a queued job: transcribed again with another model or language, or, without speakers, given them (its text aligned again and diarized). `TranscriptStorageService.replace()` swaps its segments and speaker matches and sets `language` and `diarized`; the row in `transcriptions` stays, so its id, title, note, opened flag, pin and creation time do too. Text edits and speaker corrections of the old version go with it ([Corrections by hand](#corrections-by-hand)). The job's row in `transcription_jobs` has `kind` (`transcribe_again`, `identify_speakers`; `transcribe` for a new recording) and `transcript_id`.

### Speaker ID priority

Unless the segment is unassigned, the first non-null value wins:

```
speaker_resolved  →  speaker_raw
```

A user's correction is stored in place of the match, so it wins over automatic results; `speaker_edited` marks it as one. The rule is one function in the backend (`transcript_text.effective_speaker()`) and one in the UI (`effectiveSpeaker`).

### `embedding` field

Populated by `TranscriptBuilder.attach_embeddings()` via overlap-based matching with diarization results: every sentence of a diarization turn carries the turn's embedding, so the sentences of a transcript with the same embedding are one turn. Used by `CommitService` to update speaker embeddings in memory, where a turn feeds only the speaker who holds most of it (see [Invariants](system/invariants.md) → I4).

May be `None` for a segment that overlaps no exclusive diarization turn of its own diarization speaker, or whose turn of most overlap has no embedding (a turn shorter than `EMBEDDING_MIN_DURATION`, 1 s, gets none), for every segment of a transcript without diarization, and for segments saved before the embedding model changed: those embeddings are dropped when the database is opened (see [EmbeddingService](services/EmbeddingService.md) → Changing the model).

---

## Speaker

A speaker is not a dataclass: it is a UUID4 with rows in the speaker memory tables (see [SpeakerMemoryService](services/SpeakerMemoryService.md)), read through `SpeakerMemoryService` and listed by `GET /speakers`.

| Data | Where | Who has it |
|---|---|---|
| Voice profile | `speaker_embeddings` | written only by `CommitService` |
| Display name | `speaker_names` | named (recognized) speakers |
| Palette colour | `speaker_meta.color_index` | every speaker |
| Handle | `speaker_meta.handle`, `handle_manual` | named speakers |
| Photo | `speaker_meta.photo`, the file in `$SONORUS_DATA_DIR/speaker_photos/` | named speakers, optional |
| Email addresses | `speaker_emails` (`email` lower case, the key, the case not counting; `speaker_id`) | named speakers, optional, any number; an address belongs to one speaker |

---

## Note

The note of a recording (meeting minutes), one per transcript at most, stored in the `notes` table (see [TranscriptStorageService](services/TranscriptStorageService.md)) apart from the segments and read and written through `GET`/`PUT`/`DELETE /transcripts/{id}/note`. An empty note is not stored. It is deleted with its recording.

Each write gives the note a new `version`, from one counter for all notes, and keeps its `writer`: `editor`, `mcp` or `api`, with a `name` where known. A writer that sends the version it started from is refused with `409` when the note has changed since, and every write and delete is announced as `note_changed` over `WS /ws/events`: that is how the editor follows a note an agent wrote ([Notes → Changes from elsewhere](ui/electron/notes.md#changes-from-elsewhere)).

`content` is the editor's document, Tiptap (ProseMirror) JSON, kept as the UI sends it:

```json
{ "type": "doc", "content": [
  { "type": "heading", "attrs": { "level": 2 }, "content": [{ "type": "text", "text": "Decisions" }] },
  { "type": "taskList", "content": [{ "type": "taskItem", "attrs": { "checked": false }, "content": [
    { "type": "paragraph", "content": [{ "type": "text", "text": "Send the draft", "marks": [{ "type": "bold" }] }] }
  ]}]}
]}
```

Blocks: `paragraph`, `heading` (levels 1–3), `bulletList`, `orderedList`, `taskList` with `listItem`/`taskItem`, `blockquote`, `hardBreak`; marks `bold`, `italic`, `link` (`href`). The editor's schema also has two inline nodes that point into the app rather than holding text: `timecode` (`seconds`) and `mention` (`kind` `speaker` with the speaker's `id` and the `label` last seen, or `person` with a `label` only), so a speaker is referred to by id and never by name. Markdown is derived from the document, never stored: the document keeps what Markdown cannot, such as the id behind a mention. Copy notes writes it for people; [Note Markdown](services/NoteMarkdown.md) writes it for tools and reads it back into a document, without loss. A speaker merged into another or deleted leaves no mention behind that points at no one: `TranscriptStorageService.rewrite_note_mentions()` gives the mentions to the speaker merged into, or turns each into a `text` node with the name the speaker had (the `label` if they had none) and the marks the mention had. It writes only the notes that mention the speaker and leaves their `updated_at` and `version` alone: an editor open on such a note rewrites its own mentions the same way.

`format` (`1`) is the version of this document shape, for a migration if the editor's nodes change.

---

## Highlight

A run of words of a transcript the user marked in the editor, with an optional comment (plain text, several lines). Table `highlights`: `id`, `transcription_id`, `from_segment_id` and `from_word`, `to_segment_id` and `to_word` (ends included), `comment` (`NULL` without one). A word is a run of characters other than white space, numbered from 0 in its segment's text; the words of a transcript are read in the order of its segments (by `start`), so one highlight may lie in pieces across paragraphs and turns. The rules are in `app/services/highlight_ranges.py`, and `TranscriptStorageService` applies them in the transaction of each change:

- Highlights of a transcript never overlap or touch: one added over others, or with no word between them, takes them in; it keeps the id of the first, and their comments are joined in reading order with an empty line between.
- Words taken out of a highlight cut it: what is left keeps the id and comment in its first part, a second part is a new highlight without a comment, a highlight with no words left goes with its comment.
- An edit of a segment's text keeps the highlight of the words left as they were (`difflib` over the words) and drops it from changed and deleted ones, cutting by the rule above. A deleted segment takes its words out. A change of speaker changes no words and no highlight.
- A recording transcribed again loses its highlights. One with its speakers identified keeps the text, cut where a speaker changes, and its highlights follow their words to the new segments. Deleting a recording or all data deletes its highlights.

---

## Search index

What `GET /search` searches: the text of every segment, the title a recording shows and every block of a note (a paragraph, heading or list item, with a speaker mention as the speaker's name now and a timecode as `[12:34]`), in three SQLite FTS5 tables with Ё written as Е. They are derived from the tables above and never edited on their own: triggers on `segments` and `TranscriptStorageService`'s writes keep them in step ([Search index](services/TranscriptStorageService.md#search-index), invariant [I7](system/invariants.md#i7--the-search-index-matches-the-data)).

---

## Calendar

A calendar the user added in Settings → Integrations, and the events of its feed ([CalendarService](services/CalendarService.md)). Table `calendars`: `id` (UUID4), `kind` (`url` or `file`), `name` (`''` until the feed gives one or the user names it), `position` (the order of adding), `added_at`, `refreshed_at` (UTC ISO 8601 of the last refresh that read the feed, `NULL` before the first) and `error` (why the last refresh failed, `NULL` if it did not). The address of a `url` calendar is not in the database: Electron keeps it, encrypted. The `.ics` file of a `file` calendar is copied to `$SONORUS_DATA_DIR/calendars/<id>.ics`.

Table `calendar_events`: one row per occurrence, keyed by `calendar_id`, `uid` and `start`; `start` and `end` in UTC ISO 8601 (`2026-12-01T09:00:00+00:00`, so they compare as text), `title`, `organizer` (JSON `{name, email}`, `NULL` without one) and `attendees` (JSON `[{name, email}]`). Only events from 60 days back to a day ahead of the last refresh are kept, without cancelled and all-day ones. A refresh replaces a calendar's events whole; a failed one keeps them. Delete all data deletes every event and keeps the calendars.

Table `recording_events`: the calendar event a recording is linked to, one row per recording, keyed by `transcription_id` ([EventLinkService](services/EventLinkService.md)). It is a snapshot taken when the recording was linked: `calendar_id` (no foreign key, the calendar may be removed), `calendar_name` (the calendar's name then), `uid`, `start` and `end` (UTC ISO 8601), `title`, `organizer` and `attendees` as in `calendar_events`. A refresh, a removed calendar and Delete all data's clearing of the cache leave it as it is; deleting the recording deletes it, and so does Delete all data.

---

## Backend settings

Settings the backend needs itself, such as the switch of the [MCP server](api/mcp.md) and whether jobs use the GPU, are rows of `app_settings` (`key`, `value`), kept by [AppSettings](services/AppSettings.md). Delete all data clears them.

---

## Database schema

Everything above lives in one SQLite file, `$SONORUS_DATA_DIR/speaker_memory.db`: transcripts, segments, notes, the search index, speaker memory, the transcription queue, the backend's settings and the calendars with their events. One chain of numbered steps in `app/db/migrations.py` makes and changes every table of it; no service creates or alters a table.

- **Version.** `PRAGMA user_version` is the number of the last step applied (`migrations.LATEST`). `ensure_schema(db_path)` applies the missing steps in order. The API calls it first of all at start-up (`open_database()` in `app/api/main.py`), and every service that opens the database calls it too, so a job's process or a test never works on a database at another version.
- **One step, one transaction.** Each step runs in a transaction of its own (`BEGIN IMMEDIATE`) together with the new version number. A step cut short (a crash, a full disk) is rolled back whole, CREATE and ALTER TABLE included, and runs again at the next start. A second process opening the database meanwhile waits and then finds the step done.
- **Adding a step.** A function of the connection under the next number in `STEPS`, and `LATEST` raised to it. A released step is never edited. `tests/test_db_migrations.py` brings the database of every release up and compares it with a new one; a release that changes the schema adds its snapshot to `tests/fixtures/db/` (`tests/fixtures/db/make_snapshots.py`).
- **Step 1.** A new database gets the whole schema at once. A database of 0.2.0 to 0.3.2 had two counters of its own instead, `_ts_schema_version` (transcript tables, 6 to 12) and `_meta.schema_version` (speaker tables, 3 to 5), and the queue and settings tables had none. Step 1 takes what those releases had not done yet, then drops both counters. Before it changes such a database it copies it to `speaker_memory.db.before-migration` next to it (the SQLite backup API, so the write-ahead log is in the copy). The copy is made once and never overwritten or removed by the app; Delete all data leaves it too. If the copy cannot be made, nothing is changed and the backend does not start.
- **Step 2.** The queue's jobs get `kind` and `transcript_id`, for jobs over a finished recording; jobs queued before stay `transcribe`.
- **Step 3.** The table `highlights` ([Highlight](#highlight)).
- **Step 4.** The table `job_step_times`: how long each step of a finished job took, for the progress of the next ([Transcription Queue](services/TranscriptionQueue.md#progress-of-the-running-job)).
- **Step 5.** The column `transcription_jobs.live_text`: the text the light pass of a live recording made while it was recorded, as JSON, kept with the job until its transcript is saved or the job is deleted ([Live Transcription](services/LiveTranscription.md)); NULL for every other job.
- **Step 6.** The columns `started_at` and `ended_at` of `transcriptions` and of `transcription_jobs`: when a live recording started (its first track) and was stopped, as local time with its UTC offset (`2026-12-09T15:30:00+01:00`). The job gets them when the recording is queued, so they outlive a restart before it runs, and its transcript keeps them; Transcribe again and Identify speakers leave them. NULL for an import and for every recording made before this step. `transcriptions.created_at` stays the time the transcript was saved; the date of a recording is `COALESCE(started_at, created_at)` (`RECORDED_AT` in `transcript_storage_service.py`), which every list, date filter and order by date goes by.
- **Step 7.** The tables `calendars` and `calendar_events` ([Calendar](#calendar)).
- **Step 8.** The table `recording_events`: the calendar event a recording is linked to ([Calendar](#calendar)).
- **Step 9.** The table `speaker_emails`: the email addresses of speakers ([Speaker](#speaker)).
- **Step 10.** The column `transcriptions.pin_position`: the place of a pinned recording in Pinned of the sidebar, the smallest on top; NULL for one not pinned, every recording before this step included. A recording newly pinned gets one less than the smallest (`set_pinned_many()`), a new order numbers them from 0 (`set_pin_order()`). It goes with the recording's row, so deleting a recording or Reset data takes its pin away; Transcribe again and Identify speakers keep it.
- **Step 11.** The columns `segments.speaker_edited` and `segments.text_auto`: what the user corrected by hand, apart from what a job made ([Corrections by hand](#corrections-by-hand)). Every segment before this step counts as unedited: `0` and `NULL`.
- **Refused databases.** The backend does not start on a database it cannot bring up, and leaves the file as it was: one of a newer version of Sonorus (`user_version` above `LATEST`), or one older than 0.2.0 or with counters that do not fit together. It writes `SONORUS_DB_REFUSED newer` or `SONORUS_DB_REFUSED unsupported` to stderr, and the app says why in its start-up dialog instead of a generic backend error ([Electron](ui/electron/overview.md)).

`_meta` keeps values that are not the schema: `embedding_model` (the model that computed the voices; another one resets them, see [SpeakerMemoryService](services/SpeakerMemoryService.md)), `voice_averaging` (how the stored profiles were averaged; another way recomputes them at start-up, see [CommitService](services/CommitService.md) → `recompute_outdated_profiles()`) and `handle_format`.

---

## Object lifecycle

```
TranscriptBuilder.build()
    → Transcript created, speaker_resolved populated

TranscriptBuilder.attach_embeddings()
    → segment.embedding populated where possible

TranscriptStorageService.save()
    → writes the effective speaker to segments.speaker_id and the embeddings;
      after a load it is speaker_resolved

CommitService.commit_recognized_speakers()
    → recomputes the profiles of the recognized speakers from the database

TranscriptStorageService.replace() + CommitService.commit_replaced()
    → a new version of a finished recording (transcribed again, speakers
      identified): its segments replaced, the speakers of both versions
      recomputed from the database

user review (Electron editor)
    → a speaker change writes segments.speaker_id; CommitService.commit_speaker()
      and release_speaker() recompute the profiles it touched
```
