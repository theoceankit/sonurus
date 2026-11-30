---
sidebar_position: 0
---

# Architecture

How Sonorus is put together: the parts it is built from, the processes that run, and the path a recording takes from audio to a transcript with known speakers.

---

## Stack

| Component | Role |
|---|---|
| [Electron](https://www.electronjs.org/) | Desktop window and main process (`electron/`) on Linux, macOS and Windows |
| React + TypeScript, Vite | The UI in the window (`ui/`, built into `ui/dist`) |
| FastAPI + uvicorn | Backend: REST and WebSocket API, MCP endpoint (`app/`) |
| [WhisperX](https://github.com/m-bain/whisperX) | Speech recognition and word timestamp alignment |
| [PyAnnote](https://github.com/pyannote/pyannote-audio) | Diarization and speaker embeddings |
| PyTorch | Model inference, on CUDA or the CPU |
| NumPy / scikit-learn | Embedding operations, cosine similarity |
| SQLite | Transcripts, notes, the search index, speaker memory and the transcription queue, in one file ([Database schema](../data-models.md#database-schema)) |

---

## Processes

| Process | What it does |
|---|---|
| Electron main process | Starts the backend and stops it on quit (`electron/backend.js`), opens the window, keeps the tray ([Electron UI](../ui/electron/overview.md)) |
| Window | The UI; talks to the backend over HTTP and WebSocket on `127.0.0.1:8000` and writes no data of its own |
| Backend | The API, the transcription queue and every write to the data directory, live recordings included |
| Pipeline child process | One per transcription job: loads the models and computes; stopped at once when the queue pauses ([Pipeline Process](../services/PipelineProcess.md)) |

`npm start` and the packaged app start the backend themselves. In development it can also run alone: `.venv/bin/uvicorn app.api.main:app --host 127.0.0.1 --port 8000 --timeout-graceful-shutdown 5` (never with `--reload`).

---

## Pipeline

```
POST /queue/jobs → copy imported audio → queue → child: transcribe → extract_all
  → backend: resolve → build → attach_embeddings → save → commit recognized speakers
  → [review in the editor → recompute the speakers it changes]
```

| Step | Where | Code | What it does |
|---|---|---|---|
| 0 | Backend | `audio_store.import_audio()` | Copies an imported file into `recordings/` so the transcript does not depend on the original; a live recording is already there |
| 1 | Child | `TranscriptionService.transcribe()` | WhisperX recognition and alignment, PyAnnote diarization |
| 2 | Child | `EmbeddingService.extract_all()` | One PyAnnote pass: a voice per `SPEAKER_XX` and an embedding per turn |
| 3 | Backend | `SpeakerMemoryService.resolve_with_scores()` | Matches the voices against known speakers by cosine similarity; pure, writes nothing ([invariant I1](invariants.md#i1--resolve-is-pure)) |
| 4 | Backend | `TranscriptBuilder.build()` | Assembles the `Transcript` from the recognition result and the speaker mapping |
| 5 | Backend | `TranscriptBuilder.attach_embeddings()` | Attaches turn embeddings to segments by overlap |
| 6 | Backend | `TranscriptStorageService.save()` | Saves the transcript and its segments |
| 7 | Backend | `CommitService.commit_recognized_speakers()` | Recomputes the profiles of speakers already in memory that the job recognized ([CommitService](../services/CommitService.md)) |
| 8 | Backend | `ensure_levels()` | Works out the waveform for the player ([Waveform](../services/Waveform.md)) |

Every import and live recording becomes a job in the [transcription queue](../services/TranscriptionQueue.md): jobs are kept in the database and run one at a time in the background, and the queue can be paused, reordered and retried. Speakers are resolved once the child is done, against speaker memory as it is at that moment, so changes the user made while the job ran count.

After that the user reviews the transcript in the editor. Every speaker correction is written to the segment in the database and replaces the automatic result ([invariant I3](invariants.md#i3--the-users-correction-always-wins)), and `CommitService` recomputes the profiles of the speakers it touches from the database ([invariant I4](invariants.md#i4--commitservice-recomputes-embeddings-from-all-db-segments)). It is the only code that writes speaker memory ([invariant I2](invariants.md#i2--only-commitservice-writes-speaker-embeddings)).

---

## Where to read on

- Data: [Data Models](../data-models.md); lifecycles: [State Machines](state-machine.md); rules that must hold: [Domain Invariants](invariants.md).
- Backend: [API endpoints](../api/endpoints.md), [Services](/category/services), [Configuration](../environment/configuration.md).
- UI: [Electron UI](../ui/electron/overview.md).
