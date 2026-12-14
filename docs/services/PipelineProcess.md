---
sidebar_position: 9
---

# Pipeline Process

`app/services/pipeline_process.py` runs the transcription pipeline of a queued job ([Transcription Queue](TranscriptionQueue.md)) in a child process.

---

## Why a child process

A thread cannot be stopped from outside. A cancelled job used to run until the next progress checkpoint, and `Transcribing audio…` (Whisper, alignment and diarization in one call) can take minutes. A child process is stopped at once, on any step, and all its memory — GPU memory included — is freed when it exits.

The cost is the child's start-up: it imports torch, WhisperX and PyAnnote again, about 3 s per job on top of loading the models (which every job did before as well).

---

## Split of work

| Child process | Backend process |
|---|---|
| `create_controller()`, `TranscriptionController.analyse()` — models, ASR, alignment, diarization, embeddings; `analyse_segments()` for a recording whose speakers are identified (`args["segments"]`: its text, aligned again; no Whisper is loaded) | Speaker resolution and the `Transcript` (`build_transcript()`), title, the waveform levels (`ensure_levels()`), `storage.save(transcript, job_id)` or `storage.replace()` for a job over a finished recording (the job leaves the queue in the same transaction), `CommitService.commit_recognized_speakers()` or `commit_replaced()`, `api_memory.reload()` |

The child only computes and sends its analysis back, pickled: `{"result": aligned WhisperX result with diarization speakers, "voices": {SPEAKER_XX: voice}, "turns": [{start, end, speaker, embedding}], "diarized": bool}`, the speakers, voices and turns empty for a job without diarization. It never reads speaker memory. The backend resolves the speakers once the child is done, against memory read from the database at that moment, so names, speakers and profiles changed while the job ran (in the editor, the Speakers window or by an earlier job's commit) count, and a speaker removed meanwhile is never matched. A stopped job never leaves anything in the database.

---

## `run_pipeline_process(args, on_progress, cancel_event)`

`args`: `audio_path`, `whisper_model`, `language`, `db_path`, `device`. Starts a `spawn` child, relays its progress to `on_progress`, and returns the analysis.

`on_progress(step)` gets each step as it starts. If it also has `share(value)` and `text(fragments)` (the queue's reporter does), they get how much of the step is done and Whisper's text as it comes; a plain callback gets the steps only. In the child the controller's `on_progress` is `_ChildProgress`, which sends all three; it sends a share only when it moved by a percent (alignment reports one per segment, thousands on a long recording) and the first share of each step at once.

`device` (`cuda` / `cpu`) goes to `create_controller()`. For `cpu` — the user turned the GPU off in Settings — the child sets `CUDA_VISIBLE_DEVICES=""` before it imports PyTorch: it takes no GPU memory, and `app.config` in the child agrees that there is no GPU.

- `cancel_event` is checked every 0.2 s; once set, the child is terminated (killed after 5 s) and `PipelineCancelled` is raised. Pausing the queue, a live recording starting, deleting the running job and backend shutdown set it.
- If `on_progress` raises, the child is stopped and the exception propagates.
- The child never outlives the call.

Messages from the child (over a `Pipe`):

| Message | Result in the backend |
|---|---|
| `("progress", step)` | `on_progress(step)`: a step starts (`app/services/job_steps.py`) |
| `("share", value)` | `on_progress.share(value)`: 0…1 of the step done |
| `("text", [{start, end, text}])` | `on_progress.text(fragments)`: Whisper's text of a chunk, as it is decoded ([Transcription Service](TranscriptionService.md)) |
| `("done", analysis)` | returned |
| `("failed", error_code, message, language)` | `JobFailed(error_code, message, language)`: a failure with a code, which the queue stores as the job's `error_code` |
| `("error", type_name, message)` | `RuntimeError(message)` |
| none, child killed by SIGTERM / SIGINT / SIGHUP | `PipelineInterrupted` (a `PipelineCancelled`): stopped from outside, not a failure |
| none, child exited otherwise (e.g. the OOM killer's SIGKILL) | `RuntimeError("Transcription process exited unexpectedly (code N)")` |

The child tells a coded failure from any other with `job_error_code()` (`app/services/job_errors.py`), which imports nothing heavy: it still works when the ML imports were what failed. The codes and how running out of memory is recognized: [Transcription Queue → Worker](TranscriptionQueue.md#worker). A death without a message, such as the OOM killer's SIGKILL, has no code.

### The child's lifetime belongs to the backend

The child starts in `_child_main()`:

- On POSIX it calls `os.setsid()`, and it ignores SIGINT. Ctrl+C in a terminal or a signal to the backend's process group goes through the backend's shutdown, which stops the child and keeps its job in the queue — a child dying first would otherwise fail the job.
- A **lifeline** pipe: the backend holds the write end and never writes. If the backend dies without stopping the child (SIGKILL, crash), the pipe closes and the child exits at once instead of holding the GPU until the job ends.

A signal sent to every process (session logout, system shutdown) still reaches the child; that death is `PipelineInterrupted` and the job goes back to `waiting`.

ML modules are imported inside the worker, not at module level: the spawned child imports this module first, and warnings are silenced before those libraries load and again after (Lightning resets its logger levels on import).

### The API process loads no ML libraries

Only the child needs PyTorch, torchaudio, WhisperX, PyAnnote (with Lightning and Transformers) and scikit-learn. Imported by the API process they took about 3.5 of the 4 s `app.api.main` took to import, and the window waited for them. So the API process starts without them:

- `app.config` works out `DEVICE` on first read ([Configuration → The device](../environment/configuration.md#the-device)).
- `create_controller()` (`app/services/service_factory.py`) imports `TranscriptionService` and `EmbeddingService` when it is called, in the child; `TranscriptionController` names them for types only, so `build_transcript()` runs in the API process without them.
- Voices are compared with `cosine_similarity()` of `app/services/voice_vector.py`, in NumPy; it gives what scikit-learn's did, a zero vector included.
- The MCP SDK loads only while MCP is switched on ([MCP → Lifespan](../api/mcp.md#lifespan)).

`tests/test_startup_imports.py` starts the app in a fresh process and fails when any of these libraries is loaded after `GET /health`. In CI, where they are not installed, the same mistake shows as an import error.

---

## Tests

`RUN_PIPELINE_IN_SUBPROCESS` is `True` in production. `tests/conftest.py` sets it to `False`: API tests patch `create_controller` in the test process, which only works when the pipeline runs in-process (the router then also calls `_release_models()` to drop model references and empty the CUDA cache). `tests/test_pipeline_process.py` covers the child-process path with app-free stand-in workers from `tests/pipeline_workers.py`.
