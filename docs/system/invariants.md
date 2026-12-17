---
sidebar_position: 2
---

# Domain Invariants

Rules that must always hold. Violating any of these corrupts speaker memory or produces incorrect transcripts.

---

## I1 — `resolve()` is pure

`SpeakerMemoryService.resolve()` returns a `{SPEAKER_XX → id}` mapping and never mutates `known_speakers` or any other stored state. The same holds for `resolve_with_scores()`, which `resolve()` calls and which also returns the similarity of each match.

**Why:** `resolve()` runs before the user has reviewed or confirmed speaker assignments. Writing to memory at this point would corrupt the database with unverified data.

**In code:** `app/services/speaker_memory_service.py` — `resolve()` only reads `self.known_speakers`, never writes to it. `save()` is never called inside `resolve()`.

---

## I2 — Only `CommitService` writes speaker embeddings

No code other than `CommitService` may call `SpeakerMemoryService.update_embedding()` or write to `speaker_embeddings`.

Permitted exceptions that do not write embeddings:
- `SpeakerMemoryService.save_names_only()` — writes only `speaker_names` (display names). Called from `PATCH /speakers/{id}` and via `create_named_speaker()` when a user assigns segments to a new name or creates a speaker with `POST /speakers`.
- `SpeakerMemoryService.set_color()` — writes only `speaker_meta` (palette color). Called from `PATCH /speakers/{id}` and, with the optional `color_index`, when `POST /transcripts/{id}/speaker-assignments` creates a speaker by name.
- `SpeakerMemoryService.set_handle()` and the handle that `save_names_only()` makes from a new name — write only `speaker_meta` (handle). Called from `PATCH /speakers/{id}` and when a speaker is created by name.
- `SpeakerMemoryService.set_photo()` and `remove_photo()` — write only `speaker_meta` (photo) and the photo file in `speaker_photos/`. Called from `PUT` and `DELETE /speakers/{id}/photo`.
- `SpeakerMemoryService.set_emails()`, `add_email()`, `remove_email()` and `move_emails()` — write only `speaker_emails`. Called from `PATCH /speakers/{id}`, an assignment with `speaker_email` and its undo, and `CommitService.merge_speaker()`.
- `SpeakerMemoryService.remove_speaker()` — deletes a speaker (embedding, names, color, handle, photo) from memory and DB. Called only through `CommitService`: `recompute_or_remove()` and `release_speaker()` drop unnamed speakers left without segments, `release_speaker()` also a speaker an undone assignment created, `delete_speaker()` (`DELETE /speakers/{id}`) first unassigns the speaker's segments so nothing can recompute the profile back, and `merge_speaker()` (`POST /speakers/{id}/merge`) first moves them to the speaker who stays.
- `SpeakerMemoryService.take_identity()` — gives one speaker the names, colour, handle and photo of another; writes only `speaker_names` and `speaker_meta`. Called only through `CommitService.merge_speaker()`, for a speaker without a name who takes the merged speaker's.
- `SpeakerMemoryService.remove_embedding()` — forgets a speaker's voice and keeps the name and color. Called only through `CommitService.release_speaker()` (segment assignment and its undo), for a named speaker left with nothing to compute a voice from after their segments went to someone else, so that a given-away voice does not stay as their profile.
- `SpeakerMemoryService.clear()` — deletes every speaker (embeddings, names, colors, handles, photo names) and drops the in-memory state. Called only from `POST /data/reset` (full data reset), which runs `TranscriptStorageService.clear()` first, so no segments remain to recompute from.
- `CommitService.recompute_outdated_profiles()` — once after an update that changes how voices are averaged or from which recordings (`_meta.voice_averaging` differs from `config.VOICE_AVERAGING_ID`): recomputes every stored profile from the database with `_avg_from_db()`, then writes the mark. Called by the backend at startup, before the queue starts.
- The embedding-model reset in `SpeakerMemoryService._init_db()` — when the database's voices were computed by another embedding model (`_meta.embedding_model`), deletes every `speaker_embeddings` row together with every `segments.embedding`, so no segments remain to recompute from either. Names, colours, handles and photos stay.

**Why:** Centralising embedding writes to `CommitService` makes it possible to reason about when and why voice profiles change. Name management and cleanup are deliberately separated from embedding updates.

**In code:** `app/services/commit_service.py` — `commit_speaker()`, `commit_recognized_speakers()`, `recompute_or_remove()`, `release_speaker()`, `merge_speaker()` and `recompute_outdated_profiles()` are the only methods that call `update_embedding()` + `save()`; `confirm_match()` goes through `commit_speaker()` and `undo_assignment()` through `commit_speaker()` and `release_speaker()`. `PATCH /speakers/{id}` with a `name` goes through `commit_speaker()` too, after `save_names_only()`.

**Target state:** The principle stays. If multi-user support or streaming transcription is added, `CommitService` should become a write coordinator with a queue or transaction log — but it remains the single entry point for embedding writes.

---

## I3 — The user's correction always wins

The effective speaker for any segment is always resolved as:

```
unassigned ? UNASSIGNED : speaker_resolved ?? speaker_raw
```

`unassigned` (set when the segment's speaker is deleted) wins over every speaker field: such a segment has no speaker until the user assigns one, and it never falls back to the unstable `speaker_raw`. `UNASSIGNED` is a pseudo-id — never stored in `segments.speaker_id` and never a speaker in memory.

A user's correction rewrites `segments.speaker_id`, which loads as `speaker_resolved`, and sets `segments.speaker_edited`; a correction of the text keeps the job's text in `segments.text_auto` ([Data Models → Corrections by hand](../data-models.md#corrections-by-hand)). No automatic step writes a segment's speaker after the job that made the transcript: matching runs once, before the save. Only a new version of the recording (transcribed again) replaces corrected segments, as the user asked.

**Why:** The speaker the user chose is the explicit user decision. An automatic result written over it would silently undo user corrections.

---

## I4 — `CommitService` recomputes embeddings from all DB segments

Whenever a speaker's embedding is updated, `CommitService` queries **all** segments for that speaker across all transcripts from the database and recomputes the average from scratch using a **centroid-of-centroids** approach:

```
for each transcript:
    centroid = voice_vector(turn.embedding, turn duration for turns the speaker owns in that transcript)
speaker_embedding = normalise(mean(centroids))
```

`voice_vector()` (`app/services/voice_vector.py`) is the one definition of a voice: each embedding scaled to length 1, weighted by its duration, averaged and scaled to length 1; a 1-second turn does not count as much as a minute. The voice `resolve()` compares (turns weighted by their duration) and a voice's candidates use the same function.

Every sentence of a diarization turn carries the turn's embedding (`TranscriptBuilder.attach_embeddings()`), so the sentences of a transcript with the same embedding are one turn. A turn feeds only the speaker who holds more than half of its sentences' duration now, once, with the duration of all its sentences; unassigned sentences hold their share too, and a turn held half and half feeds nobody. A sentence the user moves to another speaker therefore does not take the voice of the person who said the rest of the turn: the receiving speaker gets a voice from that recording only once they hold most of the turn. The voice of a speaker in one transcript, for their candidates, is computed the same way.

Each recording contributes exactly one centroid regardless of how many segments it contains, so a long recording does not outweigh a short one. The stored embedding has no say in which recordings count: the result depends on the database alone.

A recording where a named speaker is a possible match the user has not confirmed yet (recognized below `POSSIBLE_MATCH_CEILING`, see `GET /transcripts/{id}/speaker-candidates`) is left out of that speaker's profile, whatever the recompute is for. Confirming it (`POST /transcripts/{id}/possible-matches/{speaker_id}/confirmed`) recomputes the profile with it; taking the confirmation back recomputes without it again. A speaker without a name has no confirmation to wait for, so their low matches count at once.

When a speaker has nothing left to compute from, it matters how the segments went. Given to someone else (`CommitService.release_speaker()`), they took the voice with them: a named speaker keeps the name but loses the profile, and is not recognized until given segments again. Deleted with their recording or on their own (`CommitService.recompute_or_remove()`), the named speaker keeps the profile, so deleting a recording does not make the app forget a person. An unnamed speaker with no segments left goes in both cases.

It must never use the aggregated embeddings produced by `EmbeddingService.extract_all()` (the per-`SPEAKER_XX` aggregate, computed before the user has corrected anything), and must never use incremental averaging over previous embedding values.

**Why:** Recomputing from current DB state means:
- Retroactive corrections are reflected immediately: reassigning segments from A to B moves the turns B now holds most of, on the next commit for A and B.
- Auto-recognized speakers are updated after each new session automatically.
- Multiple commit calls are idempotent — the result does not drift, because the stored profile never decides which recordings count.
- Per-transcript equal weighting prevents a many-segment recording from dominating the embedding.
- A profile built from the wrong recording is rebuilt from the right ones as soon as that recording is given to someone else; nothing stale decides what counts.
- An unconfirmed possible match is a guess: in the profile it would make the next recording of the same wrong voice match at a high similarity, with nothing left to review.

**In code:** `app/services/commit_service.py` — `_avg_from_db(speaker_id)` is the single averaging kernel; all commit methods call it. `TranscriptStorageService.get_embeddings_grouped_by_transcript(spk_id, with_durations=True)` returns `{transcription_id: [(embedding, turn duration)]}` for the turns the speaker owns; `_avg_from_db()` drops the transcripts where `is_possible_match()` holds for the speaker's row of `TranscriptStorageService.matches_of_speaker()`. The aggregated dict from `EmbeddingService.extract_all()` is never passed into `CommitService`; only the per-segment list is used (attached to the transcript via `TranscriptBuilder.attach_embeddings()`).

**Dirty tracking:** `SpeakerMemoryService.save()` only writes to `speaker_embeddings` for speakers marked dirty by `update_embedding()`, and only writes `speaker_names` rows for names changed by `set_name()` on that instance. This prevents a long-lived instance with stale in-memory state (the API singleton or a pipeline job) from overwriting embeddings or names written by another instance.

**One instance, several threads:** the API's instance is changed by request threads and reloaded by the queue thread. A change that reads memory, recomputes and saves holds `SpeakerMemoryService.lock` from start to end: every `CommitService` method does, and so does a rename in `PATCH /speakers/{id}`. Otherwise a reload between `update_embedding()` or `set_name()` and the save drops the change unsaved ([SpeakerMemoryService](../services/SpeakerMemoryService.md#threads)).

**Target state:** The principle stays.

---

## I5 — Speaker classification rule

A speaker is **RECOGNIZED** if and only if they have a display name entry in `speaker_names` (label `display`). All others are **UNRECOGNIZED**.

- `SPEAKER_00`, `SPEAKER_01`, … — raw diarization output, always UNRECOGNIZED.
- UUID4 without a name in `speaker_names` — committed to memory but not yet named, UNRECOGNIZED.
- UUID4 with a `display` label in `speaker_names` — RECOGNIZED.
- UUID4 with a `display` label and no profile in `speaker_embeddings` — a speaker made with `POST /speakers` (or one whose segments are too short): RECOGNIZED, listed and assignable, but `resolve()` never matches them until segments give them a profile.

The display name is **never** stored as the speaker ID. All IDs in `speaker_embeddings` and `segments.speaker_id` are UUID4 strings (`xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`).

**In the UI:** a speaker is unrecognized when `GET /speakers` has no row with a name for their id (`namedSpeaker()` in `ui/src/screens/Editor/transcript.ts`; `stackSpeakers()` in `recordings.ts` for the sidebar), which also covers a raw `SPEAKER_XX` label. Such speakers are numbered Unknown speaker N in order of first appearance; the `UNASSIGNED` pseudo-id is shown as Unassigned and takes no number.

**Handles:** every RECOGNIZED speaker has a handle (`speaker_meta.handle`, as in `@alice.smith`) and only they do. Unlike names, handles are unique whatever the case; the database keeps them so with a unique index. A handle is not an identity either: it follows the name unless set by hand, and the speaker stays the same UUID. See [Speaker handles](../api/endpoints.md#speaker-handles).

**Why:** Decoupling identity (UUID) from display name means renaming a speaker only updates `speaker_names` without touching segment data or embeddings. Display names are not unique: two different people named "Alice" coexist as two UUIDs, and assigning segments to a new name always creates a new UUID. The UI marks speakers that share a name and shows their usage and their handles to tell them apart.

**Target state:** The principle stays.

---

## I6 — Speaker matching is exclusive (one-to-one)

During `resolve()`, each known speaker may be matched to at most one new `SPEAKER_XX`, and each `SPEAKER_XX` may be matched to at most one known speaker. Assignments are made greedily by descending cosine similarity score.

**Why:** Without exclusivity, one known speaker could absorb all new speakers, and one new speaker could be split across multiple known identities — both producing nonsensical results.

**In code:** `app/services/speaker_memory_service.py` — `resolve()` maintains `assigned_new` and `assigned_known` sets; any candidate where either side is already taken is skipped.

**Target state:** The principle stays. Greedy assignment is correct for the usual 2–5 speakers but is not globally optimal when similarity scores are close and there are many candidates.

---

## I7 — The search index matches the data

After any write, `search_segments`, `search_titles` and `search_notes` hold exactly the segments, titles and note blocks stored, as they read now: no hit for text that is gone, none missing for text that is there.

**Why:** Search answers from the index alone and reads the data only for the hits it returns; a stale row is a hit pointing at text that is not there, a missing one a recording that cannot be found.

**In code:** triggers on `segments` (`app/db/search_index.py`) keep segments, whoever writes them. Titles and notes are written only by `TranscriptStorageService` methods, each of which updates the index in the same transaction (`save`, `update_title`, `save_note`, `delete_note`, `rewrite_note_mentions`, `delete`, `clear`). A note's mention reads as the speaker's current name, so whatever changes a name calls `reindex_notes_mentioning()`: `PATCH /speakers/{id}` and `CommitService.merge_speaker()`. New code that writes a title or a note, or changes a speaker's name, does the same. `tests/test_search_index.py` covers every path.

**Target state:** The principle stays.


---

## I8 — A queued job and its transcript never exist together

A transcription job is deleted from `transcription_jobs` in the same transaction that saves its transcript (`TranscriptStorageService.save(transcript, job_id)`). A job over a finished recording (transcribe it again, identify its speakers) is deleted in the same transaction that replaces that recording's segments (`TranscriptStorageService.replace(db_id, transcript, job_id)`). Nothing after the save fails the job: the speaker commit and the API's memory reload only log their errors. The calendar event of a live recording is looked up before the save and written in its transaction; a failed lookup saves the recording without one.

**Why:** The queue runs again every job still in it at the next start, and offers Retry on a failed one. A job that outlived its saved transcript — a backend stopped while finishing, a failure after the save — would save the same recording a second time.

**In code:** `transcription_job.run_job()` passes the job's id to `save()` or `replace()` and wraps the steps after it; slow work (the waveform levels) runs before the save. `tests/test_transcription_job.py` and `tests/test_transcript_storage_service.py` cover a backend that dies after the save, a failing reload and a failed save.

**Target state:** The principle stays.
