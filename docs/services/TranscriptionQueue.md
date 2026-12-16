---
sidebar_position: 10
---

# Transcription Queue

`app/services/transcription_queue.py` (`TranscriptionQueue`) runs transcription jobs one at a time; `app/services/job_store.py` (`JobStore`) persists them. `app/services/transcription_job.py` (`make_job_runner`) is what runs one job. The API is described in [API Endpoints → Transcription queue](../api/endpoints.md#transcription-queue).

---

## Without diarization

A job stores `diarize` (`transcription_jobs.diarize`, `1` for jobs from before the column). It stays through a restart and a retry and can be changed, like the model and the language, until the job runs. With `false` the job needs no diarization model.

## Jobs over a finished recording

A job has a `kind`. `transcribe` makes a new recording. `transcribe_again` and `identify_speakers` work on the finished recording `transcript_id`: when done, its segments are replaced and it keeps its id, title and note ([API](../api/endpoints.md#post-transcriptsidtranscribe-again)). A recording has one such job at most (`add()` raises `TranscriptBusy`), found by `job_for_transcript()`. The job's audio is the recording's own file: `delete()` leaves it, and `delete_for_transcript()`, called when the recording is deleted, removes the job alone. An `identify_speakers` job runs no Whisper; its `whisper_model` is empty.

## Rules

- The queue as a whole is **running** or **paused**. Pausing stops the running job at once; it goes back to `waiting` and later runs again **from the start** (no partial progress is kept).
- At start-up a job left `running` (backend stopped mid-job) is `waiting` again. A job whose transcript was saved is not among them: the save deleted it. If any job is `waiting`, the queue comes up **paused**, so left-over work does not take the machine by itself. With nothing waiting (empty, or only `failed` jobs) it comes up running in `auto` mode and paused in `manual` mode.
- **Start mode** (stored): `auto` — a running queue waits for new jobs when it runs out of them, so adding a job runs it unless the queue is paused. `manual` — the queue pauses itself when nothing is left to run; jobs added while it runs are picked up in the same pass.
- **Live recording** ([Live Recording Service](./LiveRecordingService.md)): `recording_started(state)` pauses a running queue and stops its job (`paused_by_recording`); `recording_updated(state)` changes the phase; `recording_stopped(*events)` — called after the recording is queued — resumes only in `auto` mode and only if the recording paused it, and sends its events (`recording_failed`, `recording_source_lost`) before the snapshot. A pause by the user (before or during the recording) stays. `notify(event)` sends an event that changes nothing in the queue — `mic_app_active` and `call_ended`, from [MicActivityService](./MicActivityService.md) and the live recording — followed by the snapshot. The state is `recording` in the snapshot (`{phase, title, started_at, sources}` or `null`), so a window that connects mid-recording shows it. Jobs can be added while recording.
- A **failed** job moves to the end of the queue with its error and is skipped until `retry()`, which puts it back at the end as `waiting`. It is never retried by itself: a persistent error would loop.
- A **finished** job leaves the queue — it is a transcript now (`job_done` event).
- `delete()` removes a job and its audio (`discard_owned_audio()`: the live recording or the import copy; the user's original is never touched), except the audio of a job over a finished recording, which belongs to the recording. A running job is stopped first. `delete_many(ids)` does the same for several (`POST /queue/jobs/delete`) under one lock: the others go first, then the running one among them is stopped, and one snapshot follows them all, from the worker when it stopped one. Ids already gone are passed over; it answers how many were deleted.
- Title, model and language can be edited on every job except the running one.

---

## Worker

One daemon thread (`start_worker()` / `stop_worker()`, called by the API lifespan) takes the first `waiting` job whenever the queue runs and nothing blocks it, marks it `running` and calls `run_job(job, on_progress, cancel_event)`. The outcome:

| Outcome | Job |
|---|---|
| Transcript id returned | Already deleted by the save (deleted here otherwise); `job_done` |
| `PipelineCancelled` (pause, recording, delete, shutdown) | `waiting` (or deleted, if a delete stopped it) |
| `PipelineInterrupted` — the child was stopped from outside (SIGTERM/SIGINT/SIGHUP: logout, shutdown, a task manager) | `waiting`, and the queue pauses |
| An exception with an error code (`job_error_code()` in `app/services/job_errors.py`) | `failed`, moved to the end; `job_failed` with `error_code` and, for a language, `error_language` ([the codes](../api/endpoints.md#job)) |
| Any exception while the worker is stopping | `waiting` (the child may die from the shutdown first) |
| Any other exception | `failed`, moved to the end; `job_failed` with `error_code: null` |

`job_error_code()` reads the code from the error itself: `AlignmentModelMissingError`, `LanguageNotSupportedError`, `WhisperModelUnknownError`, `ModelNotInstalledError`, `AudioUnreadableError` and `JobFailed` (what the pipeline child reported) carry a `job_error_code`. Running out of memory is known by what the libraries say: a `MemoryError` or `std::bad_alloc` is `out_of_ram`; torch's `OutOfMemoryError`, or a message with "out of memory" or `ALLOC_FAILED` (ctranslate2, cuBLAS, cuDNN), is `out_of_memory`. A coded failure stays `failed` even while the worker stops: it was not caused by the shutdown.

`stop_worker()` stops the running job; it stays in the queue as `waiting`.

A storage error in the worker — while it picks the next job or records an outcome (a full disk, say) — does not end the thread. It is logged with its traceback and the queue pauses, so it does not fail again on every job; `running_job_id` is cleared whatever happened. A job that was not finished goes back to `waiting` if the store still allows it, otherwise the next start of the backend does it (`reset_running()`). A finished job is a transcript already: its `job_done` still goes out. A `delete()` that was stopping the job raises the storage error instead of waiting.

`prepare_restart()` is called before the app restarts the backend (`POST /gpu/restart`): from then on the worker starts no job. It returns `False` while a job runs (the job is not interrupted) and `True` once nothing runs; then it stores `resume_after_restart` (the time, or empty if the queue was paused). The next queue reads and clears it: a mark younger than 5 minutes brings the queue up **running** although jobs are waiting; an older one (the app quit instead of restarting) is ignored.

The preparation is a lease of `RESTART_LEASE` (30 s), renewed by every call; the app asks every few seconds while it waits. If nobody asks again in that time (the restart failed, the window was closed), it lapses: the worker logs it, clears `resume_after_restart` and goes on. `cancel_restart()` drops it at once the same way; `POST /gpu/restart` calls it when there is nothing left to apply (a pack removed while the app waited).

`hold()` keeps the worker from starting a job and raises `QueueBusy` if one is running — `POST /data/reset` clears the queue inside it. `is_running()` is what `DELETE /speakers/{id}` checks: only a running job blocks it, queued ones resolve speakers when they run.

---

## Running one job — `make_job_runner(storage, memory_db_path, on_saved, device)`

1. `device()` is asked: the API passes `job_device(get_app_settings())` ([AppSettings](AppSettings.md)), so the choice of Settings → GPU acceleration counts from the next job on and never changes a running one. The job's language and models are checked (`require_job_models()`) and its file probed (`probe_audio()`), so a missing model or an unreadable file fails it with a code before any model loads ([the codes](../api/endpoints.md#job)). An `identify_speakers` job reads the recording's segments now, to align their text; no Whisper model is checked or loaded for it. The player's waveform levels start to be worked out in a thread of their own (`ensure_levels()`, cached next to the audio, [Player](../ui/electron/player.md)): the player shows them filling up as the job goes. Then `Loading models…`, then the pipeline's analysis (`TranscriptionController.analyse()`, or `analyse_segments()` for `identify_speakers`) — in a child process in production ([Pipeline Process](PipelineProcess.md)), in-process in tests (`create_controller()`, then `_release_models()`).
2. If the job was cancelled meanwhile: `PipelineCancelled`, nothing is saved.
3. `Building transcript…`: speaker memory is read from the database now, not when the job started, and `build_transcript()` resolves the speakers against it. A speaker named, created or recomputed while the job ran is recognized; one removed meanwhile is not matched.
4. The job's title is set. The waveform levels are waited for, so only quick steps follow the save. A failure is logged and the levels are worked out when the recording is first played; a job deleted with its audio meanwhile leaves no levels behind.
5. `Saving to database…`, `storage.save(transcript, job_id, started_at, ended_at, event)` (the job's recording times, none for an import, and the calendar event a live recording overlaps most, looked up right before: [EventLinkService](./EventLinkService.md)): the job is deleted from the queue in the same transaction. From here on the transcript exists and the job does not, so a backend that stops (quit, crash, kill) does not run the job again at the next start. Until the outcome, `running_job_id` still names the job while `jobs` no longer lists it.
   A job over a finished recording calls `storage.replace(transcript_id, transcript, job_id)` instead: the recording's segments are replaced and the job deleted in one transaction, its title is not touched. A recording deleted meanwhile gets nothing.
6. `CommitService.commit_recognized_speakers()` with the same memory; `commit_replaced()` with the speakers of the old version for a job over a finished recording.
7. `on_saved()` (the API reloads its cached speaker memory); returns the transcript id.

Nothing after the save fails the job: a failure in steps 6 or 7 is logged, the outcome is still the transcript id and `job_done` goes out. A failed job would offer Retry, and a retry would save the recording twice.

---

## Progress of the running job

`on_progress`, which the queue hands to `run_job`, is a reporter (`_Reporter`): called with a step as before (it raises `PipelineCancelled` once the job is cancelled), it also takes `share(value)`, `text(fragments)` and `meta(device=…, audio_seconds=…)` ([Pipeline Process](PipelineProcess.md)). The queue keeps a `JobProgress` (`app/services/job_progress.py`) for the running job, from the moment it starts:

- **Share done.** The job's steps (`job_steps.steps_of(kind, diarize)`: `load`, `transcribe`, `align`, `diarize`, `voices`, `build`, `save`; a job without speakers has no `diarize` and `voices`, one identifying speakers no `transcribe`) each count by a weight; the steps before the current one count whole, the current one by its share. A skipped step (no speech) counts as done. The share never goes back.
- **Weights.** Once `run_job` says the device, the weights are the median shares of each step over the last 10 finished jobs of the same kind, device, Whisper model and diarize (`JobStore.recent_step_times()`); a step none of them ran, and every step before there are any, keeps its share of the device's defaults (`default_weights()`: `GPU_WEIGHTS` or `CPU_WEIGHTS`, measured with large-v3 on AMI meetings; diarization is the slow part on the CPU). Until `run_job` says the device, their average.
- **Steps that report no share.** Loading the models, building the transcript and saving report nothing while they run; the first is a tenth of a short job on a GPU. They count by the time they usually take (`expected_seconds()`: the median of the last like jobs, `DEFAULT_SECONDS` before there are any: 6 s to load), no further than 90 % of the step, and the queue sends a snapshot every `SHARE_PUBLISH_INTERVAL` while one runs (`_tick()`), so the fill does not stand still and then jump.
- **Time.** `elapsed` runs from the start of the job; a job that is paused or cancelled starts over, and so does its time. `remaining` is null before the job is 5 % done and 20 s in (the models load first, whatever the audio's length); then it is the rest at the pace so far. It counts down by itself, drops at once when the pace says less, and rises only when the pace says more by a minute or more, so it does not jump up and down.
- **Text.** Whisper's text as it comes is kept in order and sent as `text_fragments` events (with no snapshot after them); `text_event()` gives the whole text so far, which `WS /ws/queue` sends a window that connects. When the job ends — done, failed, paused, cancelled, deleted — its text and progress go, and an empty `text_fragments` with `reset` says so. Nothing of it is stored.
- **The live recording's text.** The light pass of a live recording ([Live Transcription](LiveTranscription.md)) hands its text to `recording_text(fragments)`, which keeps it while the recording runs and sends it as `text_fragments` with the owner `{"recording": true}`; `recording_text_event()` gives it whole to a window that connects. `recording_started()` starts it empty; `recording_stopped()` drops it with an empty `reset`: by then the recording is queued with the text (`add(…, job_id, live_text)`, kept by `JobStore` with the job, `live_text(job_id)`), and it goes with the job's row when the job is deleted or its transcript saved.
- **Snapshot.** `progress` is `{fraction, elapsed, remaining}` of the running job, null otherwise. A new step publishes a snapshot at once; a share within a step at most every `SHARE_PUBLISH_INTERVAL` (0.5 s).
- **Steps' times.** After a job is done (its transcript saved), the seconds of each step it ran go to `job_step_times` with its kind, device, Whisper model, diarize and the length of its audio (`JobStore.record_step_times()`; the newest 200 jobs are kept). A failure there is logged and never fails the job. A job that did not finish keeps nothing.

The queue's clock is `time.monotonic`; tests pass one of their own.

---

## Events

`subscribe(callback)` delivers, after every change, a `snapshot` (the same shape as `GET /queue`) and the `job_done` / `job_failed` events, and the running job's `text_fragments` (see above). Snapshots are built and delivered under one lock, so a subscriber never gets an older snapshot after a newer one. Callbacks must be quick; `WS /ws/queue` hands them to the event loop with `call_soon_threadsafe`.

---

## Storage — `JobStore`

Tables in the same database file as transcripts (`DB_PATH`), made by `app/db/migrations.py` like every table ([Database schema](../data-models.md#database-schema)); `JobStore` brings the file to the schema with `ensure_schema()` when it opens it:

- `transcription_jobs` (`id` TEXT PK, `position`, `audio_path`, `title`, `whisper_model`, `language`, `status` `waiting`/`running`/`failed`, `error`, `error_code`, `error_language`, `created_at`, `diarize`, `kind`, `transcript_id`, `live_text`, `started_at`, `ended_at`) — ordered by `position`. `started_at` and `ended_at` are when a live recording started and was stopped (NULL for any other job); `save()` gives them to the transcript.
- `transcription_queue_settings` (`key` PK, `value`) — `start_mode`, `resume_after_restart`.
- `job_step_times` (`job_id` TEXT PK, `kind`, `device`, `whisper_model`, `diarize`, `audio_seconds`, `steps` JSON `{step: seconds}`, `finished_at`) — the newest 200 finished jobs ([Progress](#progress-of-the-running-job)).

Whether the queue is paused and which job runs are not stored.
