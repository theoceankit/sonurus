---
sidebar_position: 1
---

# State Machines

Key state machines in the system — places where explicit states exist, transitions have defined triggers, and current state determines what actions are valid.

---

## 1. App Session

The window keeps one screen, the Editor, with the Speakers and Settings windows over it. Transcription jobs run in the background and never block navigation — there is no dedicated "Transcribing" view state.

```mermaid
stateDiagram-v2
    [*] --> Idle

    Idle --> Reviewing : sidebar recording clicked
    Reviewing --> Idle : back button
    Reviewing --> Reviewing : sidebar recording clicked
```

**Idle** — Home screen is shown. No active transcript. Accepts file picker or new recording modal.

**Reviewing** — `EditorView` is shown with a real `Transcript`. User can edit speakers and reassign speaker identity. Clicking any recording in the left sidebar loads it from the database and replaces the current editor. Available from both Idle and Reviewing.

**Transcription queue (orthogonal to navigation state)** — The backend runs queued jobs one at a time while the user navigates. The UI keeps the latest snapshot from `WS /ws/queue` and shows each job as a row among the recordings of the sidebar (new files at the top of This week, a job over a recording in its place), with Pause / Resume, Retry, the job's settings and delete. On completion a toast offers to open the recording and the sidebar refreshes. See [Transcription → The queue](../ui/electron/transcribe.md).

**Live recording (orthogonal too)** — The backend owns it: `starting → live → stopping → none`, shown in the queue snapshot (`recording`). A window starts and stops it but holds nothing of it, so closing the window does not end it, and a window that opens mid-recording shows it from the first snapshot. Stopping, or a capture process that ends by itself, saves the recording and queues it before the queue may run again. See [Live Recording Service](../services/LiveRecordingService.md).

---

## 2. ML Pipeline

Jobs from `POST /queue/jobs` are persisted and run one at a time by the queue's worker thread ([Transcription Queue](../services/TranscriptionQueue.md)), which runs the pipeline in a child process ([Pipeline Process](../services/PipelineProcess.md)) and saves the result itself. An exception at any step up to the save fails the job: it moves to the end of the queue with its error and a `job_failed` event goes out over `WS /ws/queue`. Pausing the queue stops the child at once, on any step; the job then waits and later runs again from the start. Saving the transcript deletes the job from the queue in the same transaction; what follows (the speaker commit, the API's memory reload) cannot fail it, and a backend that stops after the save does not run it again — a recording is saved once.

A job over a finished recording runs the same way. Transcribing it again takes the same steps; identifying the speakers of a recording without them aligns its own text again instead of running Whisper ("Aligning text…", then "Identifying speakers…"). Instead of a new transcript, Saving replaces that recording's segments, in the same transaction that deletes the job (`TranscriptStorageService.replace()`), and `CommitService.commit_replaced()` recomputes the speakers of both versions. While the job exists the recording's text and speakers cannot be edited.

```mermaid
stateDiagram-v2
    [*] --> LoadingModels : job started

    LoadingModels --> Transcribing : models loaded
    Transcribing --> IdentifyingSpeakers : ASR + alignment done
    IdentifyingSpeakers --> BuildingTranscript : embeddings extracted
    BuildingTranscript --> Saving : transcript built
    Saving --> [*] : saved, job deleted → done event

    LoadingModels --> [*] : exception → error event
    Transcribing --> [*] : exception → error event
    IdentifyingSpeakers --> [*] : exception → error event
    BuildingTranscript --> [*] : exception → error event
    Saving --> [*] : save failed → error event
```

Each step sends a progress message over WebSocket, displayed in the sidebar job card.

| Step | Key calls |
|---|---|
| Loading models | Just before it, the models the job needs are checked (`require_job_models()`) and the file is probed (`probe_audio()`: `audio_unreadable` if ffmpeg cannot read its first second). Then, in the child, `create_controller()`: `TranscriptionService()`, and `EmbeddingService()` for a job with diarization |
| Transcribing audio | `TranscriptionService.transcribe()`: WhisperX ASR, its text sent chunk by chunk as it is decoded |
| Aligning words | WhisperX alignment, inside `transcribe()` |
| Identifying speakers | pyannote diarization, inside `transcribe()` |
| Recognizing voices | `EmbeddingService.extract_all()` — a voice per diarization speaker and per turn |
| Building transcript | In the backend: `SpeakerMemoryService()` read now → `resolve()` → `TranscriptBuilder.build()` → `TranscriptBuilder.attach_embeddings()` |
| Saving | `TranscriptStorageService.save(transcript, job_id)`, which deletes the job → `CommitService.commit_recognized_speakers()`. A job over a finished recording: `replace(db_id, transcript, job_id)` → `commit_replaced()` |

---

## 3. Transcript

A transcript has no lifecycle states of its own once the job has saved it. One just made by the pipeline and one opened later from the sidebar are the same: per-segment `embedding` values are stored in the `segments.embedding` BLOB column and read back with the transcript, and a speaker change in either goes through `CommitService` (`commit_speaker()`, `release_speaker()`; `undo_assignment()` for an undo) and updates long-term speaker memory at once.

:::note
`Transcript.status` is always `'draft'`. There is no Committed state: what the user's review changes shows only as its effect on speaker memory and is not recorded anywhere.
:::

:::note[Non-speaker edits bypass the commit pipeline]
Inline segment text edits (`update_segment_text`) write directly to the `segments` table via `TranscriptStorageService` and do **not** invoke `CommitService`. Segment and transcript deletes remove audio from the DB, so they call `CommitService.recompute_or_remove()` for the affected speakers to keep embeddings consistent with the remaining segments. Speaker reassignment goes through `CommitService` (see [I2](./invariants.md#i2--only-commitservice-writes-speaker-embeddings)).
:::

---

## 4. Segment: Speaker Identity

Each `Segment` carries two speaker fields and the `unassigned` flag.

```mermaid
stateDiagram-v2
    [*] --> Raw : diarization output

    Raw --> Resolved : resolve(), or a new UUID in build()
    Raw --> Unassigned : no diarization speaker

    Resolved --> Resolved : user reassigns in UI
    Resolved --> Unassigned : DELETE /speakers/{id}
    Unassigned --> Resolved : user assigns a speaker
```

**Effective speaker** = `UNASSIGNED` if `unassigned`, else `speaker_resolved ?? speaker_raw`

| Field | Set by | Stable across sessions |
|---|---|---|
| `speaker_raw` | `TranscriptionService` — diarization | No — `SPEAKER_00` can be a different person next run |
| `speaker_resolved` | `SpeakerMemoryService.resolve()` (cosine similarity, ≥ 0.6, `SPEAKER_SIMILARITY_THRESHOLD`) or a new UUID from `TranscriptBuilder`; replaced by the user's choice | Yes |

**Raw is never persisted.** `resolve()` maps only diarization speakers that have an embedding (enough speech). `TranscriptBuilder.build()` gives every other `SPEAKER_XX` its own new UUID (one per label per transcript — an unnamed speaker without a voice profile), and segments with no diarization speaker at all (`UNKNOWN`) start as **Unassigned**. So a stored segment always has either a UUID or the unassigned flag.

**Resolved** is stored in `segments.speaker_id` and read back into `speaker_resolved`. A user's correction rewrites that column (`set_segments_speaker()`), so from then on it is the segment's speaker, and sets `segments.speaker_edited`, which tells a speaker chosen by the user from a matched one ([Data Models → Corrections by hand](../data-models.md#corrections-by-hand)).

**Unassigned** — the segment's speaker was deleted (`CommitService.delete_speaker()`). `segments.speaker_id` is `NULL` and `segments.unassigned = 1`; the same state is used for segments diarization gave no speaker. The segment does not fall back to `speaker_raw`, feeds no voice profile, and is never committed. Assigning a speaker to it — one segment or all unassigned segments of a transcript at once — sets `speaker_id` and clears the flag. Undoing that assignment is the only way back to this state from a user's action (`POST /speaker-assignments/undo`).

:::note
`resolve()` is a pure function — it never mutates `SpeakerMemoryService.known_speakers`. The Raw → Resolved transition is the only moment in the pipeline where speaker matching runs automatically.
:::

---

## Cross-Layer Notes

- **Every speaker change the user makes has a lasting effect**, whenever the transcript was made: it rewrites `segments.speaker_id` and `CommitService` recomputes the profiles of the speakers it touched.
- **The App Session's Reviewing state is the only context in which Transcript and Segment state transitions can occur.** Background transcription jobs do not affect the current editor state.
- **resolve()** (the Raw → Resolved transition for all segments) runs exactly once per version of a transcript — when the pipeline is done, in the backend, before the user sees that version (a recording transcribed again, or given its speakers, gets a new version). It reads speaker memory as it is then: changes the user made while the job ran count.
