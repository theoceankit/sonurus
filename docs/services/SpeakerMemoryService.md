---
sidebar_position: 2
---

# Speaker Memory Service

`SpeakerMemoryService` provides persistent speaker identity across sessions.

Diarization produces unstable IDs (`SPEAKER_00`, `SPEAKER_01`) that change from recording to recording. This service matches them against known voice profiles in persistent memory and returns stable IDs.

**Key contracts:**
- `resolve()` is a pure function — it never writes to memory
- Memory is only written via `CommitService` (`update_embedding()` + `save()`)

---

## Storage

Data is stored in SQLite (`speaker_memory.db`). The service manages four tables:

```sql
CREATE TABLE speaker_embeddings (
    id        TEXT PRIMARY KEY,        -- always a UUID4
    embedding BLOB NOT NULL,           -- float32, little-endian
    count     INTEGER NOT NULL DEFAULT 1
)

CREATE TABLE speaker_names (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    speaker_id TEXT NOT NULL,          -- no FK: a name may exist before any embedding
    label      TEXT NOT NULL,          -- e.g. "display"
    name       TEXT NOT NULL           -- not unique: two people may share a name
)

CREATE TABLE speaker_meta (
    speaker_id    TEXT PRIMARY KEY,
    color_index   INTEGER NOT NULL DEFAULT 0,  -- palette slot 0..4
    handle        TEXT,                        -- @ivan.petrov without the @; only for named speakers
    handle_manual INTEGER NOT NULL DEFAULT 0,  -- 1: set by hand, stays when the name changes
    photo         TEXT                         -- file name in speaker_photos/; only for named speakers
)
CREATE UNIQUE INDEX speaker_meta_handle ON speaker_meta (handle COLLATE NOCASE)

CREATE TABLE speaker_emails (
    email      TEXT PRIMARY KEY COLLATE NOCASE,  -- lower case; one speaker's
    speaker_id TEXT NOT NULL                     -- only named speakers
)

CREATE TABLE _meta (
    key   TEXT PRIMARY KEY,
    value TEXT
)
```


Every row of `speaker_meta` is written as an upsert of its own columns: a colour save never wipes the handle or the photo, nor a handle save the colour. Handles are unique through the index, not through the in-memory state, since the API and a pipeline job each hold their own instance. `_meta` also keeps the handle format (`handle_format`) and how the stored profiles were averaged (`voice_averaging`, read and written by `voice_averaging()` / `set_voice_averaging()`; see [CommitService](CommitService.md) → `recompute_outdated_profiles()`).

**Photos.** `speaker_meta.photo` is the name of a file in `$SONORUS_DATA_DIR/speaker_photos/` (`app/services/speaker_photos.py`): a fresh UUID4 hex plus `.jpg`, `.png` or `.webp`, new with every upload. `set_photo()` checks that the bytes are the image their type says, writes the file (temporary file, then rename), stores the name and deletes the file it replaces; `remove_photo()` clears it. Only a named speaker has a photo (`PhotoNeedsName`). The files belong to the instance built with `photos_dir`, the API's: its `remove_speaker()` deletes the speaker's file too. An instance without it (a pipeline job) leaves files alone, and the backend removes files no speaker refers to when it starts (`remove_orphan_photos()`). A photo is metadata like the colour: it never reads or writes an embedding.

**Emails.** `speaker_emails` holds a speaker's email addresses, any number, each one speaker's (the key). They are metadata like the photo: not cached in memory, read from the database each time, and never seen by `resolve()`. `normalize_email()` trims and lowers an address and checks it: one `@` with something on both sides, no spaces, at most 254 characters (`InvalidEmail`). `check_emails(spk_id, emails, named=None)` checks a list without writing: it raises `InvalidEmail`, `EmailNeedsName` for a speaker without a name, or `EmailTaken` (with the owner) for an address of another speaker, and returns the list normalized, sorted and without repeats. `set_emails()` replaces the list in one transaction, `add_email()` adds one (`True` if it was new), `remove_email()` takes one away, and `move_emails(from_id, to_id)` gives all of one speaker's to another, for a merge. `get_emails()`, `emails_by_speaker()` and `speaker_by_email()` read them. `remove_speaker()` and `clear()` delete them.

Runtime in-memory state:
```python
known_speakers = {
    "550e8400-e29b-41d4-a716-446655440000": np.array([...], dtype=float32),
}

known_names = {
    "550e8400-e29b-41d4-a716-446655440000": {"display": "Alice"},
}
```

---

## ID formats

| Format | Source | Description |
|---|---|---|
| UUID4 | `resolve()` (new voices), `create_named_speaker()` | All current speaker IDs |

---

## Threads

The API's instance (`get_memory_service()`) is shared by the request threads (sync routes run in FastAPI's thread pool) and the queue's worker thread, which calls `reload()` after every saved transcript. Every method that changes the in-memory state holds the instance's re-entrant lock, `memory.lock`: `set_name()`, `save()`, `save_names_only()`, `reload()`, `reload_names()`, `update_embedding()` and the other setters. A change made of several calls holds it for all of them, so a reload or another request never lands in between and drops what is not saved yet:

- every public method of [CommitService](CommitService.md) (read memory, recompute, save);
- a rename in `PATCH /speakers/{id}` (`set_name()` then `save_names_only()`).

A reader that walks `known_speakers`, `known_names` or `known_handles` takes a copy under the lock (`SearchService`, `GET /transcripts/{id}/speaker-candidates`), since a request may be adding a speaker meanwhile. Reading one entry (`get_name()`, `get_handle()`) needs no lock: `reload()` replaces the dictionaries whole. `tests/test_speaker_memory_race.py` forces each interleaving.

A pipeline job's instance belongs to the queue thread alone.

## Methods

### `__init__(db_path="speaker_memory.db", threshold=SPEAKER_SIMILARITY_THRESHOLD, photos_dir=None)`

Brings the database to the schema ([Database schema](../data-models.md#database-schema)) and loads known speakers.

**Parameters:**
- `db_path` — path to the SQLite file
- `threshold` — minimum cosine similarity for a match (default `SPEAKER_SIMILARITY_THRESHOLD`, `0.6`)
- `photos_dir` — the folder of speaker photos (`speaker_photos/`); only the API's instance gets it, so only it writes and deletes photo files (see Photos above)

---

### `resolve(new_embeddings) → dict`

Matches new speakers against known ones using **exclusive greedy matching**.

**Algorithm:**
1. Computes cosine similarity between each new speaker and each known speaker
2. Sorts all pairs by score (descending)
3. Assigns top-down: each known speaker is claimed by at most one new speaker
4. New speakers without a match above `threshold` receive a new UUID4

**Input:**
```python
{
    "SPEAKER_00": np.array([...]),
    "SPEAKER_01": np.array([...])
}
```

**Output:**
```python
{
    "SPEAKER_00": "550e8400-...",   # matched from memory
    "SPEAKER_01": "6ba7b810-..."   # new speaker
}
```

**Important:** this method never modifies `self.known_speakers`. Only `CommitService` may update memory.

---

### `resolve_with_scores(new_embeddings) → tuple[dict, dict]`

The same matching as `resolve()`, which calls it, and the similarity of each match: `({"SPEAKER_00": "550e8400-..."}, {"550e8400-...": 0.64})`. New speakers have no score. Just as pure. `TranscriptionController` puts the scores on `Transcript.match_scores`, and `TranscriptStorageService.save()` keeps them for possible matches.

---

### `update_embedding(spk_id, embedding, count=None)`

Updates or registers a speaker embedding. Marks the speaker dirty so `save()` will persist it.

The only correct way to write to `known_speakers` from outside the service.

---

### `get_name(spk_id, label="display") → str | None`

Returns the speaker's name for the given label from `known_names`. Returns `None` if no name is set.

---

### `set_name(spk_id, name, label="display")`

Writes a name to `known_names` and marks the speaker's names dirty (in memory only, until `save()` or `save_names_only()` is called).

---

### `save()`

Persists dirty embeddings and dirty names to SQLite in one transaction.

Dirty tracking:
- only speakers touched by `update_embedding()` since the last `save()` are written to `speaker_embeddings`;
- only names changed by `set_name()` since the last save are written to `speaker_names`, and only for speakers that have an embedding.

This prevents a long-lived instance with stale in-memory state from overwriting data written by another instance. In particular, the pipeline job holds its own instance for the whole transcription; without name dirty tracking its final `save()` reverted speaker renames made in the UI while the job was running.

Called only from `CommitService`.

---

### `save_names_only()`

Persists names changed by `set_name()` since the last save (including speakers without an embedding) to `speaker_names` without touching `speaker_embeddings`. Each of those speakers whose handle was not set by hand then gets the handle made from the new name. Called from `PATCH /speakers/{id}` and the assign-by-name path.

---

### Handles

What a handle is and how one is made: [Speaker handles](../api/endpoints.md#speaker-handles). The generator is `app/services/speaker_handle.py`, pure functions.

- `get_handle(spk_id) → str | None`, `is_handle_manual(spk_id) → bool` — from `known_handles`, loaded with the other state.
- `set_handle(spk_id, handle | None)` — a handle set by hand, normalized (no `@`, lowercase), or with `None` the one made from the name again. Raises `InvalidHandle`, `HandleTaken` (with `owner_id`) or `HandleNeedsName`.
- `check_handle(text, exclude_id=None) → str` — the handle `text` stands for if it is valid and free; raises like `set_handle()`. The API calls it before anything is written.
- `suggest_handle(name, exclude_id=None) → str` — the handle a name gives now, numbered if taken.
- `get_handle_format()` / `set_handle_format(fmt)` — one of `HANDLE_FORMATS`, otherwise `ValueError`.

A handle is written by `SpeakerRepository.write_handle()` in one `BEGIN IMMEDIATE` transaction that reads the handles taken and writes the new one, so two writers cannot take one handle.

---

### `find_by_name(name, label="display") → str | None`

Returns the speaker UUID for the given display name, or `None` if not found. Names are not unique, so with several matches it returns one of them.

---

### `speaker_ids() → set[str]`

Every speaker memory knows about: with a voice profile (`known_speakers`), a name (`known_names`), or both. `GET /speakers` adds speakers that only have segments.

---

### `get_color_index(spk_id) → int | None` / `set_color(spk_id, color_index)`

Read / persist the palette slot. `set_color()` raises `ValueError` outside `0..PALETTE_SIZE-1` and writes `speaker_meta.color_index` immediately. Called from `PATCH /speakers/{id}` and from `POST /transcripts/{id}/speaker-assignments` when it creates a speaker by name with `color_index`.

---

### `remove_speaker(spk_id)`

Removes a speaker — embedding, names, color, handle and emails — from memory (including pending dirty entries) and from the database. Works for speakers that only have a name; no-op if the speaker is unknown.

Called only through `CommitService`: `recompute_or_remove()` and `release_speaker()` drop unnamed speakers left without segments, `delete_speaker()` removes a speaker the user deleted (after its segments were unassigned), and `merge_speaker()` removes the speaker merged into another (after its segments moved).

---

### `take_identity(from_id, to_id)`

Gives `to_id` who `from_id` is: its `speaker_names` rows and its `speaker_meta` row (colour, handle, whether the handle was set by hand, photo), in one transaction. The row of `from_id` is deleted before `to_id`'s is written, so the handle is free for the unique index. The photo file stays where it is; only its owner changes, so the `remove_speaker(from_id)` that follows no longer sees it. `from_id` keeps its embedding, if any, and nothing else. Writes no embedding; called only by `CommitService.merge_speaker()`, for a `to_id` without a name.

---

### `clear() → int`

Deletes every speaker — named ones included — from `speaker_embeddings`, `speaker_names`, `speaker_meta` and `speaker_emails`, and resets `known_speakers`, `known_counts`, `known_names`, `known_colors`, `known_handles` and all dirty sets, so a later `save()` / `save_names_only()` cannot restore anything. Every handle is free again. `_meta` (schema version, migration flags, the handle format) is kept. Returns the number of speakers removed. Used only by `POST /data/reset`.

---

### `_init_db()`

Brings the database to the schema (`ensure_schema()`, [Database schema](../data-models.md#database-schema)); the tables are made there, not here. Then every named speaker without a handle gets one in the handle format, the one heard first (earliest transcript of their segments) first, so they keep the handle without a number; speakers without segments come last, by id. On a database of a release before handles (0.3.0 and earlier) that gives every named speaker a handle; afterwards it finds none to do. Last, if `_meta.embedding_model` is not `EMBEDDING_MODEL_ID` (a database of an earlier version, or of another embedding model), it sets every `segments.embedding` to `NULL`, deletes every `speaker_embeddings` row and writes the mark — voices of another model cannot be compared with new ones. Names, `speaker_meta` (colours, handles) and `segments.speaker_id` are kept, so named speakers stay, without a voice profile until new recordings give them one. A new database just gets the mark. This is a data reset, not a migration step: the schema version does not change.

---

### `create_named_speaker(name, label="display", handle=None) → str`

Creates a new UUID4 speaker ID, sets its display name and persists it via `save_names_only()`, which gives it the handle made from the name. A `handle` given is checked first (nothing is created if it is refused) and then set by hand. Does not write an embedding: `CommitService` adds one once segments with embeddings are assigned to the new ID. Used by `POST /transcripts/{id}/speaker-assignments` (`speaker_name`) and `POST /speakers`.

---

## `threshold` parameter

`SPEAKER_SIMILARITY_THRESHOLD` is `0.6`, chosen on the [quality tests](../testing/quality.md#speaker-recognition-threshold) with the WeSpeaker embeddings: the same person in another recording scores 0.56–0.95 there (median about 0.85, lower on short or call-quality recordings), other people at most 0.49, also with three groups of four people in one memory. Above about 0.7 named speakers of short recordings are often not recognised; below about 0.5 other people start to be matched.

`SPEAKER_SUGGESTION_THRESHOLD` (`0.5`) is a separate value and changes no matching: it only decides whether `GET /transcripts/{id}/speaker-candidates` marks the first candidate as suggested. It is lower because a voice above `threshold` is recognized by itself and comes up for review only as a possible match.

`POSSIBLE_MATCH_CEILING` (`0.7`) changes no matching either: a speaker recognized below it comes up in the Editor's review as a possible match, for the user to confirm, and the recording stays out of their profile until they do (`CommitService`). On the quality tests 5 % of the same person's scores are below 0.69, so about one recognition in fourteen does.

---

## Position in the pipeline

```
EmbeddingService.extract_all()
    → aggregated_embeddings
    ↓
SpeakerMemoryService.resolve_with_scores()
    → {"SPEAKER_00": "uuid-...", ...}, {"uuid-...": 0.64}
    ↓
TranscriptBuilder.build()
    → Transcript (speaker_resolved populated)

TranscriptStorageService.save()
    ↓
CommitService.commit_recognized_speakers(), and after each speaker change
in the editor commit_speaker() / release_speaker()
    → SpeakerMemoryService.update_embedding() + save()
```
