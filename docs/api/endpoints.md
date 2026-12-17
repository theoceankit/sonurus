---
sidebar_position: 1
---

# API Endpoints

FastAPI server (`app/api/main.py`) — start with:

```bash
.venv/bin/uvicorn app.api.main:app --port 8000 --timeout-graceful-shutdown 5
```

> **Note:** do not add `--reload`. watchfiles detects `.py` files inside `.models/` (e.g. `eval.py` from downloaded models) and restarts the server mid-download, killing active transcription or download jobs.

Interactive docs available at `http://localhost:8000/docs`.

The API version (`info.version` in `/openapi.json`) is the product version, resolved by `app/version.py`: `SONORUS_VERSION` (set by Electron from `package.json` when it starts the backend) → the `version` field of the repo's `package.json` (a backend started by hand) → `unknown`.

---

## Live recording

The backend runs a live recording from start to the queue ([LiveRecordingService](../services/LiveRecordingService.md)): it records the microphone and system audio, one capture process per track (`parec` on Linux, `sonorus-capture.exe` on Windows, `sonorus-capture` on macOS — [AudioCaptureService](../services/AudioCaptureService.md)), pauses the queue, and when the recording stops mixes the tracks into one WAV in `recordings/` and queues it. The window only starts it, shows it from the queue snapshot (`recording`) and stops it, so a recording goes on when the window is closed and a new window shows it.

### `GET /audio/capture/sources`

Returns available system audio sources for the current platform.

```json
// macOS
[{ "id": "system", "label": "System audio" }]   // a tap of every process; the id is not checked

// Linux: the default output's monitor first, then each output device's monitor
// named after the device (pactl sink description); without pactl only the first entry
[{ "id": "@DEFAULT_MONITOR@", "label": "System audio (default)" },
 { "id": "alsa_output.pci-0000_00_1f.3.analog-stereo.monitor", "label": "Built-in Audio Analog Stereo" },
 { "id": "bluez_output.58_18_62_38_72_FA.1.monitor", "label": "WH-1000XM5" }]

// Windows: the default output device first, then every active output device by name
// (empty when the helper is missing or lists nothing)
[{ "id": "default", "label": "System audio (default)" },
 { "id": "{0.0.0.00000000}.{a1b2…}", "label": "Headphones (USB Audio)" },
 { "id": "{0.0.0.00000000}.{c3d4…}", "label": "Speakers (Realtek(R) Audio)" }]
```

### `GET /audio/capture/inputs`

The microphones by name, alphabetically. The default microphone is not listed: a recording takes it with `mic_device: null`. Linux: input sources from `pactl` (none without it); Windows: input devices from the helper; macOS: the helper's microphones.

```json
{ "inputs": [{ "id": "alsa_input.usb-…Maono….analog-stereo", "label": "Maono Dynamic Microphone Analog Stereo" }] }
```

### `POST /audio/recording/start`

```json
// Request
{ "mic": true, "mic_device": null,            // null = the default microphone
  "system": true, "system_source": "@DEFAULT_MONITOR@",  // null = the default output
  "title": "Standup", "whisper_model": "large-v3", "language": null,
  "live_model": "base" }                       // null = no live text

// Response 200: the live recording, as in the snapshot
{ "phase": "live", "title": "Standup", "started_at": 1763170000.25,
  "job_id": "5b0f…",                           // the job it becomes once stopped
  "live": { "state": "starting", "error": null },  // null without a light pass
  "mic": { "on": true, "device": null, "available": true },
  "system": { "on": true, "device": "alsa_output.pci-0000_00_1f.3.analog-stereo.monitor", "available": true } }
```

Each source says whether it records now (`on`), its device (`null`: the default) and whether this computer can record it at all (`available`: false for system audio where there is none). The devices of both sources are kept even for a source that is off, for when it is turned on. `whisper_model` null is the default model; `language` null or `"auto"` is auto-detect; `diarize` (default `true`) goes to the job the recording becomes. The language and the models are checked first, as for `POST /queue/jobs`, so a recording that could not be queued does not start. Then the queue pauses (if it runs, `paused_by_recording`) and each track starts; `started_at` is when the first one started, Unix time in seconds.

`live_model` (a Whisper model of the catalog, `null` by default) starts a light pass that makes rough text while the recording runs ([Live Transcription](../services/LiveTranscription.md)); the text comes as `text_fragments` events of `WS /ws/queue` with the owner `{"recording": true}`. `live` says how it goes: `starting` while its model loads, `on`, `model_missing` (the model is not downloaded) or `failed` with `error`. None of them stops the recording, and the model is not checked before the start.

- `400` with a `code` — the language has no alignment model (`language_not_supported`), the Whisper model is not one of the catalog (`whisper_model_unknown`) or a model the job needs is not installed (`whisper_model_missing`, `diarization_model_missing`, `alignment_model_missing`)
- `400` with a `code` — the system does not let the microphone record: access refused (`mic_permission_denied`: macOS, or switched off for desktop apps on Windows) or the macOS prompt for it left unanswered for 2 minutes (`mic_permission_unanswered`); `detail` says where to allow it and nothing is recorded
- `400` — no source, or a track cannot run; `detail` says why and nothing is recorded: macOS helper missing or not ready, Linux `parec` not installed (names the package), the selected microphone or source is no longer available, no Windows output or input device, or the capture process exited right after start (its stderr)
- `409` — a recording is already in progress

### `POST /audio/recording/stop`

Answers at once with the recording in phase `stopping`. Then the tracks stop, are levelled and mixed ([AudioCaptureService](../services/AudioCaptureService.md#loudness-levelling-and-mic-merge)), the file is queued with the title, model and language of the start, and the queue is let go last, so the recording goes to the end of the queue. How it ended comes over `WS /ws/queue`: the snapshot with `recording: null` and the new job, or a `recording_failed` event. `409` without a live recording.

A track whose capture process ends by itself (a microphone unplugged, a helper that failed) stops the recording the same way, with a `recording_source_lost` event.

### `PATCH /audio/recording/sources/{kind}`

Mutes, unmutes or switches the device of a source while the recording is live; `kind` is `mic` or `system` (`422` otherwise).

```jsonc
{ "on": false }                            // mute: its capture stops, nothing more of it is recorded
{ "on": true }                             // unmute, or turn on a source not recorded from the start
{ "device": "alsa_input.usb-…" }           // another device; null for the default
// Response 200: the live recording, as in the snapshot
```

A field not sent stays as it is. Muting stops the source's capture and keeps what it recorded; a new device while on ends one capture and starts the next, while muted it is only remembered. In the saved recording a muted stretch is silence and the rest keeps its time ([AudioCaptureService → Tracks made of segments](../services/AudioCaptureService.md#tracks-made-of-segments)). The new state also goes out in the snapshot over `WS /ws/queue`.

- `400` — the capture could not start (`detail` says why; with the `code` of `POST /audio/recording/start` when the system does not let the microphone record), or system audio on a computer that has none; the source is off and the recording goes on
- `409` — no recording is live (none, starting or stopping)

### `WS /ws/recording/levels`

While a recording is live, about ten times a second how loud each source is now, in dBFS: the peak of what its track gained since the last message, of its newest 100 ms.

```jsonc
{ "type": "levels", "mic": -23.4, "system": null }   // null: off, or nothing written since
{ "type": "heartbeat" }                               // every 10 s without a live recording
```

Digital silence is `-120`. The levels are read only while a window listens; they are apart from `WS /ws/queue`, which the Electron main process listens to as well.

On macOS a saved recording whose system audio held zeros only also gets a `recording_system_silent` event: a refused System Audio Recording permission gives that silence without an error, so it is a hint of where to allow it, not a failure.

### `GET /audio/mic-watch`

```json
{ "available": true, "names": true }
```

Whether this system tells when another app holds a microphone (`mic_app_active`, `call_ended` with `mic_released` over `WS /ws/queue`), and whether it names the app. Linux with `pactl`, Windows with the capture helper and macOS 14.2 or newer with it: both true; macOS before 14.2: `available` true, `names` false; otherwise false ([MicActivityService](../services/MicActivityService.md)).

---

## Transcription queue

Transcription jobs are persisted in the database and run one at a time by the queue ([Transcription Queue](../services/TranscriptionQueue.md)). The queue as a whole is **running** or **paused**; pausing stops the running job at once and it runs again from the start later. A backend that starts with jobs waiting (e.g. one interrupted by closing the app) comes up paused; with nothing waiting it comes up running in auto mode and paused in manual mode. Each job's pipeline runs in a child process ([Pipeline Process](../services/PipelineProcess.md)).

### Job

```json
{
  "id": "d63f61eb-d5f6-40e2-a866-edb3aa1f96bb",
  "audio_path": "/data/recordings/sonorus-import-….wav",  // the app's copy
  "title": "Weekly sync",
  "whisper_model": "large-v3",
  "language": null,               // null = auto-detect
  "diarize": true,                // look for speakers
  "kind": "transcribe",           // "transcribe" | "transcribe_again" | "identify_speakers"
  "transcript_id": null,          // the finished recording of a job over one
  "status": "waiting",            // "waiting" | "running" | "failed"
  "error": null,                  // message of the last failure
  "error_code": null,             // see Job error codes below, or null
  "error_language": null,         // the language of language_not_supported or alignment_model_missing
  "created_at": "2026-09-28T13:00:17.512300",
  "started_at": null,             // a live recording's job: when it started, local time with offset
  "ended_at": null,               // ... and when it was stopped
  "has_live_text": false          // a live recording's job with text of its light pass
}
```

A finished job leaves the queue (it is a transcript now, see `job_done` below). A live recording's job has the `id` the recording got at its start (`job_id` of the snapshot's `recording`), when it started and was stopped (`started_at`, `ended_at`, kept by its transcript; `null` for every other job) and, if the recording had a light pass, `has_live_text` ([`GET /queue/jobs/{id}/live-text`](#get-queuejobsidlive-text)). A failed job moves to the end of the queue and is skipped until it is retried.

`kind` says what the job does. `transcribe` makes a new recording. The other two work on the finished recording `transcript_id` and replace its segments when done, keeping its id, title and note ([`POST /transcripts/{id}/transcribe-again`](#post-transcriptsidtranscribe-again), [`POST /transcripts/{id}/identify-speakers`](#post-transcriptsididentify-speakers)); `job_done` then carries that id. A recording has one such job at most, and its `audio_path` is the recording's own file: deleting the job leaves it. `title` is the recording's title when the job was made. An `identify_speakers` job has an empty `whisper_model`: it runs no Whisper.

**Job error codes** — `error_code` of a failed job (and of its `job_failed` event) says what went wrong, so a client can say what to do; `error` stays the raw message, for a log. A failure without a code has `null`.

| `error_code` | When |
|---|---|
| `language_not_supported` | The language (explicit, or as detected) has no alignment model; with `error_language` |
| `alignment_model_missing` | The alignment model of the language is not installed; with `error_language` |
| `whisper_model_unknown` | The job's Whisper model is not in the catalog (a job queued with a model a later version dropped) |
| `whisper_model_missing` | The job's Whisper model is not installed |
| `diarization_model_missing` | The diarization model is not installed |
| `audio_unreadable` | ffmpeg cannot read the file: damaged, not audio, without a sound track, or gone. Checked by decoding its first second before any model loads, and again when the whole file is decoded |
| `out_of_memory` | The GPU ran out of memory (torch, ctranslate2, cuBLAS or cuDNN say so) |
| `out_of_ram` | The computer ran out of memory (`MemoryError`, `std::bad_alloc`) |

A child process killed without a word (the system's OOM killer) is not taken for `out_of_ram`: it fails without a code.

### Snapshot — `GET /queue`

```json
{
  "type": "snapshot",
  "paused": true,
  "paused_by_recording": false,   // the pause came from a live recording
  "recording": null,              // the live recording: { "phase": "starting" | "live" | "stopping",
                                  //   "title", "started_at" (Unix time, s),
                                  //   "mic" / "system": { "on", "device", "available" } }
  "start_mode": "auto",           // "auto" | "manual"
  "running_job_id": null,
  "step": null,                   // progress step of the running job
  "progress": null,               // the running job: { "fraction": 0…1 (never back),
                                  //   "elapsed": s since it started, "remaining": s or null }
  "jobs": [ /* Job, in queue order */ ]
}
```

The control endpoints below return the snapshot after the change.

| Endpoint | Effect |
|---|---|
| `POST /queue/start` | Runs the queue |
| `POST /queue/pause` | Pauses it; the running job stops at once and goes back to `waiting` |
| `PUT /queue/settings` `{"start_mode": "manual"}` | `auto`: a running queue waits for new jobs when it runs out. `manual`: it pauses itself when nothing is left. Stored; `422` for other values |
| `PUT /queue/order` `{"job_ids": [...]}` | New order; must list every job exactly once, else `400` |

### `POST /queue/jobs`

`diarize` (default `true`) says whether to look for speakers. With `false` the job does not use the diarization model, and its transcript has no speakers. `QueueJob` carries the field.

Adds a job at the end of the queue and returns it (`status: "waiting"`). In `auto` mode a running queue picks it up; a paused queue stays paused.

```json
{
  "audio_path": "/absolute/path/to/file.wav",
  "whisper_model": "large-v3",   // optional — omit to use WHISPER_MODEL from config
  "language": "ru",              // optional — omit, null or "auto" for auto-detection
  "title": "Weekly sync"         // optional — defaults to the audio file name without extension
}
```

**Guards** — `400`, nothing is queued. The body is `{"detail": "…", "code": "…"}` (`RefusalResponse`): `detail` is a message for the user that names the file but never shows its path, `code` says what it is about, so a client acts on the code, not the wording:

| Condition | `code` | `detail` |
|---|---|---|
| Explicit language outside `ALIGNMENT_CATALOG`, an unknown code included (checked first) | `language_not_supported` | `"Language \"bg\" has no alignment model and cannot be transcribed. If it was detected wrongly, choose the recording's language in Transcription settings."` |
| Whisper model outside `WHISPER_CATALOG`, the id of another catalog's model (`"en"`, `"diarize"`) included | `whisper_model_unknown` | `"Whisper model \"large-v0\" is not available. Choose another model in Transcription settings."` |
| Whisper model not installed | `whisper_model_missing` | `"Whisper model \"large-v3\" is not installed. Download it in Settings."` |
| Diarization model missing (a broken installation: it ships with the app) | `diarization_model_missing` | `"The speaker diarization model is missing from this installation. Reinstall Sonorus."` |
| Explicit language in `ALIGNMENT_CATALOG` and alignment model not installed | `alignment_model_missing` | `"Alignment model for language \"ru\" is not installed. Download it in Settings."` |
| File missing | `audio_not_found` | `"\"meeting.mp3\" could not be found."` |
| File not readable | `audio_not_readable` | `"\"meeting.mp3\" could not be read."` |
| Copy failed (e.g. no disk space) | `audio_copy_failed` | `"\"meeting.mp3\" could not be copied."` (the error itself goes to the log) |
| `PATCH` of the job that is running (status `409`) | `job_running` | `"This job has started and can no longer be changed."` |
| `PATCH` of the title of a job over a finished recording, or of any setting of an `identify_speakers` job | `job_settings_fixed` | `"These settings of this job cannot be changed."` |

Other errors of the queue routes (`404`, other `409`s, `422`) keep FastAPI's plain `{"detail": …}`.

**Audio copy** — an imported file (anything outside `$SONORUS_DATA_DIR/recordings/`) is copied to `recordings/sonorus-import-<uuid>.<ext>` before the job is queued; the job and later the transcript reference the copy, and the original is never touched. A live recording is used as it is. See [Audio Store](../services/AudioStore.md).

With auto-detection the language guards cannot fire up front. The detected language is checked as soon as Whisper detects it, before the whole file is transcribed: outside the catalog the job fails with `error_code: "language_not_supported"`, and a catalog language whose alignment model is not installed (by the same check as `GET /models`, so an interrupted download counts as not installed) with `"alignment_model_missing"`, both with `error_language`. A recording without speech is not checked and becomes an empty transcript.

A job never downloads a model. Before it starts, the worker checks its explicit language (a job stored before the language guard existed), that its Whisper model is one of the catalog, and that its Whisper model, the diarization model and the alignment model of its explicit language are installed (they may have been deleted after the job was queued); if not, the job fails at once — before any transcription — with `error_code: "language_not_supported"`, `"whisper_model_unknown"`, `"whisper_model_missing"` (`"Whisper model \"small\" is not installed. Download it in Settings."`), `"diarization_model_missing"` or `"alignment_model_missing"` (with `error_language`). With auto-detect the language, and so its alignment model, is known only mid-pipeline. Then it decodes the first second of the file; a file ffmpeg cannot read fails with `"audio_unreadable"`, still before any model loads. The pipeline child runs with `HF_HUB_OFFLINE=1` and refuses `torch.hub` downloads, so models load from the local cache only.

### `PATCH /queue/jobs/{id}`

`diarize` can be changed with the other fields. Turning it on is refused with `400 diarization_model_missing` while that model is not installed.

A `transcribe_again` job keeps the recording's title (`400 job_settings_fixed`); an `identify_speakers` job has nothing to change.

Changes `title`, `whisper_model` and/or `language` — only the fields sent (`language: null` or `"auto"` = auto-detect). Allowed for waiting and failed jobs. `404` unknown job, `409` with `code: "job_running"` for the running job, `400` with a `code` as above if the new language has no alignment model or the new Whisper or alignment model is not installed, `422` for a blank title or one over 200 characters.

### `DELETE /queue/jobs/{id}`

Deletes the job **and its audio** — the live recording, or the copy of an imported file (the user's original stays). The audio of a job over a finished recording belongs to the recording and stays. A running job is stopped first. `{"deleted": true}`, or `404` for an unknown job.

### `POST /queue/jobs/delete`

Deletes several jobs in one request, each as `DELETE /queue/jobs/{id}` does, such as those selected in the sidebar: `{"ids": ["…", …]}` (1 to 10 000). The waiting ones go first, so none of them starts while the running one among them is stopped; one snapshot follows them all. Ids of jobs already gone (one that finished meanwhile) are passed over, not an error. `{"deleted": N}`, how many there were.

### `POST /queue/jobs/{id}/retry`

A failed job becomes `waiting` again at the end of the queue, its error cleared. `404` unknown job, `409` if the job has not failed, `400` if its explicit language has no alignment model, its Whisper model is not in the catalog, or its Whisper (not for `identify_speakers`), diarization (when the job looks for speakers) or (explicit-language) alignment model is not installed (same codes and texts as `POST /queue/jobs`; the job stays failed).

### `GET /queue/jobs/{id}/live-text`

The text the light pass of a live recording made while it was recorded, kept with the job the recording became until its transcript is saved or the job is deleted ([Live Transcription](../services/LiveTranscription.md)): `{"fragments": [{start, end, text}, …]}`, in seconds of the recording; a stretch skipped to keep up is `{start, end, "text": "", "skipped": true}`. A job without such text gives an empty list. `404` unknown job.

### `GET /queue/jobs/{id}/waveform?bars=N`

The player's waveform of a job's audio: `{"levels": [N heights, 0…1], "duration": seconds}`, the levels over the whole audio as `GET /transcripts/{id}/waveform` gives them. A running job works them out as it starts; if they are not cached yet, the request waits. `404` unknown job or audio file gone, `500` audio ffmpeg cannot read.

### `WS /ws/queue`

Sends the current snapshot on connect, and the live recording's and the running job's text so far, each as one `text_fragments` event with `reset`; then a snapshot after every change and these events:

```json
{ "type": "job_done",   "job_id": "…", "title": "Weekly sync", "transcript_id": 42 }
{ "type": "job_failed", "job_id": "…", "title": "Weekly sync",
  "error": "CUDA out of memory", "error_code": null, "error_language": null }
{ "type": "recording_failed", "title": "Standup", "error": "No audio was captured from the microphone." }
{ "type": "recording_source_lost", "source": "mic", "title": "Standup" }   // stopped, saved and queued
{ "type": "recording_system_silent", "title": "Standup" }   // saved and queued; macOS system audio held zeros only
{ "type": "mic_app_active", "app_id": "discord", "name": "Discord" }   // a call may have started
{ "type": "call_ended", "reason": "mic_released" }   // or "silence": the call may have ended
{ "type": "text_fragments", "owner": { "job_id": "…" }, "at": 3, "reset": false,
  "fragments": [ { "start": 81.2, "end": 109.6, "text": "…" } ] }   // Whisper's text as it comes
{ "type": "text_fragments", "owner": { "recording": true }, "at": 12, "reset": false,
  "fragments": [ { "start": 41.0, "end": 44.6, "text": "…" },
                 { "start": 44.6, "end": 103.0, "text": "", "skipped": true } ] }   // the live recording's
{ "type": "calendars_changed" }   // read GET /calendars again
{ "type": "heartbeat" }   // every 10 s while nothing changes — ignore
```

`text_fragments` carries the running job's text before alignment and speakers, a chunk of up to 30 s at a time, without the chunks the no-speech check drops: the fragments from index `at` of its text. With `reset` they are its whole text (on connect), or an empty list when the job ends, paused or not. A fragment at an index the window already has came with the whole text: skip it. No snapshot follows a text event. With the owner `{"recording": true}` it is the live recording's text from its light pass, a phrase at a time, and a stretch skipped to keep up (`skipped`); an empty `reset` says the recording ended, its text now with its job ([`GET /queue/jobs/{id}/live-text`](#get-queuejobsidlive-text)).

A recording pauses a running queue; when it ends, the queue resumes only in `auto` mode and only if the recording paused it.

The running job's progress is the snapshot's `step` (`Loading models…`, `Transcribing audio…`, `Aligning words…`, `Identifying speakers…`, `Recognizing voices…`, `Building transcript…`, `Saving to database…`; a job without speakers skips two, one identifying speakers skips Whisper) and `progress`: the share done counts the steps by weight from the times of the last like jobs on this machine ([Transcription Queue → Progress](../services/TranscriptionQueue.md#progress-of-the-running-job)). A share within a step moves the snapshot at most twice a second; a new step at once. Closing the socket changes nothing in the queue.

---

## App events

### `WS /ws/events`

What changed in the app's data, whoever changed it, for the UI to follow ([AppEvents](../services/AppEvents.md)). The first message says the socket hears every event from then on; whatever changed before it was missed, so a client reads again what it shows:

```json
{ "type": "connected" }
{ "type": "note_changed", "transcript_id": 42, "version": 18, "writer": { "kind": "mcp", "name": "Claude Code" } }
{ "type": "note_changed", "transcript_id": 42, "version": null, "writer": { "kind": "editor", "name": null } }   // deleted
{ "type": "text_fragments", "owner": { "job_id": "…" }, "at": 3, "reset": false,
  "fragments": [ { "start": 81.2, "end": 109.6, "text": "…" } ] }   // Whisper's text as it comes
{ "type": "heartbeat" }   // every 10 s while nothing changes — ignore
```

`text_fragments` carries the running job's text before alignment and speakers, a chunk of up to 30 s at a time, without the chunks the no-speech check drops: the fragments from index `at` of its text. With `reset` they are its whole text (on connect), or an empty list when the job ends, paused or not. A fragment at an index the window already has came with the whole text: skip it. No snapshot follows a text event.

`note_changed` comes after every write and delete of a note, through any route, the writer's own included: a writer knows its own by the version it got back. Mentions rewritten after a speaker is merged or deleted change no version and send nothing. Closing the socket changes nothing.

`calendars_changed` comes after every change of a calendar or of its events ([Calendars](#calendars)), the background refreshes of Electron included.

---

## Models

Manages the local model cache. The diarization model is not in it: it ships with the app (`models/speaker-diarization-community-1` next to `app/`, `app/diarization_model.py`), counts as installed while its files are there, and is never downloaded or deleted. A repo of the cache counts as installed when its HuggingFace cache dir has `refs/main`, no `.sonorus-downloading` marker and no `blobs/*.incomplete` files. `huggingface_hub` writes `refs/main` before fetching any file, so the marker (created before a download, removed after it succeeds) is what distinguishes an interrupted download from a complete one.

Model directories:
- Whisper: `.models/whisper/`
- Alignment (wav2vec2 per language): `.models/alignment/`

### `GET /models`

Returns the full catalog with install status for every model: 5 Whisper + 1 Diarization + 40 Alignment = 46 entries.

```json
[
  { "id": "large-v3", "installed": true, "bundled": false, "name": "Whisper Large v3", "size": "1.55 GB", "speed": "~1× realtime", "kind": "whisper" },
  { "id": "diarize", "installed": true, "bundled": true, "name": "Pyannote Community 1", "size": "34 MB", "speed": "—", "kind": "diarization" },
  { "id": "ru", "installed": false, "size": "~1.3 GB", "kind": "alignment" }
]
```

`bundled` is `true` for the diarization model, which ships with the app: `installed` is `false` for it only in a broken installation. Alignment rows have only `id`, `installed`, `size` and `kind`; the UI names the languages itself. `size` is the download, the files an alignment download takes (see below), worked out from the catalog's `size_bytes`: `~1.3 GB`, `~385 MB`.

### `GET /models/folder`

Where this backend keeps the models: `.models/` in its data dir, the folder of all three kinds, as an absolute path. Settings → Models shows it. `exists` is `false` until the first download creates the folder; the request does not create it.

```json
{ "path": "/home/user/.config/sonorus/.models", "exists": true }
```

### `POST /models/{model_id}/download`

Starts a background download via `huggingface_hub.snapshot_download`. Returns a `job_id` immediately.

No body. Every model the backend downloads is public, so the download, the file listing and the size check of the progress all go without credentials (`token=False`): neither an `HF_TOKEN` variable nor a token saved by `hf auth login` is sent.

Whisper downloads only the files faster-whisper loads (`_WHISPER_ALLOW_PATTERNS`). An alignment download first lists the repo's files (`huggingface_hub.list_repo_files`) and downloads only what WhisperX loads: `config.json`, `preprocessor_config.json`, `vocab.json`, `tokenizer_config.json`, `special_tokens_map.json` and `added_tokens.json` where the repo has them, and one weights file, `model.safetensors` if there is one, else `pytorch_model.bin`. The repos also hold Flax weights, KenLM language models and training leftovers, which alignment never reads. A repo with neither weights file fails with `failed`. Models downloaded in full by earlier versions stay installed as they are. The progress counts only the files to download (`huggingface_hub.model_info`), or the catalog's `size_bytes` when that fails.

Files come as a plain HTTP download from the Hub's CDN, with Xet switched off (`HF_HUB_DISABLE_XET` in the download's child process). hf_xet fetches a file's chunks in parallel and writes them to disk in large bursts, so the bytes the progress is polled from would stand still and then jump; a plain download grows steadily and resumes from a partial blob. If the Hub's server refuses the plain download — an HTTP error other than a refusal of access (401, 403 or a gated repo, `is_server_refusal()`) — that repo's partial blobs are removed and the same download runs once more through Xet; an error of that second try is the download's error. Errors of the network or of access to the model are not retried.

Valid `model_id` values:
- Whisper: `tiny`, `base`, `small`, `medium`, `large-v3`
- Alignment: two-letter language code from `ALIGNMENT_CATALOG` — `en`, `ru`, `es`, `de`, `fr`, `it`, `zh`, `ja`, `ko`, `uk`, `pt`, `ar`, `nl`, `pl`, `hi`, `cs`, `tr`, `hu`, `fi`, `fa`, `el`, `da`, `he`, `vi`, `ur`, `te`, `ca`, `ml`, `no`, `nn`, `sk`, `sl`, `hr`, `ro`, `eu`, `gl`, `ka`, `lv`, `tl`, `sv`

Unknown `model_id` returns `422`; `diarize` returns `400`: the model is part of the app. A copy earlier versions downloaded into `.models/hf/` is neither used nor deleted. One download per model: a `POST` while that model is downloading starts nothing and returns the running download's `job_id` (two downloads would write into the same cache), so a client that lost its connection can follow the same download again.

```json
{ "job_id": "a1b2c3d4-..." }
```

### `DELETE /models/{model_id}/download/{job_id}`

Cancels an in-progress download. Sets a `threading.Event`; each `snapshot_download` runs in a child process, which is terminated immediately, so the transfer stops mid-file. Partial files stay in the cache and a later download resumes them. The WS receives a `cancelled` event.

- `200` — cancel signal sent
- `404` — job not found

### `WS /ws/models/{job_id}`

Streams download progress. Sends heartbeats every 15 s to keep the connection alive during large downloads. Any number of connections may follow one download, each from the latest event at the time it connects: a connection that drops loses nothing for the next one. A finished download keeps its final event for the last 16 downloads, so a connection after the end still gets how it ended.

```json
{ "type": "heartbeat" }
{ "type": "progress", "pct": 47.3 }   // byte-level progress, 0–100
{ "type": "done" }
{ "type": "cancelled" }
{ "type": "error", "message": "...", "code": "network" }
```

`pct` is computed from filesystem polling of the HuggingFace blob directory — reflects actual bytes written to disk. It never goes down: when a download retries through Xet and its partial blobs are removed, `pct` holds until the bytes catch up.

`message` of an error is the exception as raised, such as `LocalEntryNotFoundError: Connection to huggingface.co timed out`. `code` says why, for an interface to say in its own words (`download_error_code()` in `ModelService`, by the class names of huggingface_hub's, requests' and httpx' errors and the HTTP status):

| `code` | When |
|---|---|
| `network` | No connection to the Hub: connection refused or reset, a timeout, offline with nothing in the cache. |
| `failed` | Anything else, a refusal of access (401, 403, a gated repo) included, and a download after which the model is still not installed. |

`done` means the model is installed: after `snapshot_download` returns, each repo is checked as `GET /models` checks it. Offline, `snapshot_download` returns the cached snapshot of an interrupted earlier download without fetching its missing files; such a download ends in `error` with `code: "failed"`, not `done`.

An `Unknown job` error (the job never was, or ended long ago) has no `code`.

### `DELETE /models/{model_id}`

Removes the model's HuggingFace cache directory from disk.

- `200 {"deleted": "large-v3"}` — success
- `400` — `diarize`: the diarization model is part of the app and is never deleted
- `404` — model is not installed
- `409 {"detail": "In use by the running transcription"}` — the running job uses it (its Whisper model, or the alignment model of its explicit language)
- `422` — unknown `model_id`

---

## GPU acceleration

The optional CUDA download of the packaged app (Linux, Windows) — see [GPU Pack](../services/GpuPack.md) for the states, files and the self-check. The Electron app restarts the backend to apply a download or a removal.

### `GET /gpu`

```json
{
  "blocked_reason": null,
  "gpu": { "name": "NVIDIA GeForce RTX 4060", "driver": "615.78.08", "compute_capability": "8.9" },
  "min_driver": "570",
  "min_compute_capability": "7.0",
  "state": "not_installed",
  "pending": null,
  "error": null,
  "download_size": 3920000000,
  "device": "cpu",
  "torch": "2.8.0+cpu",
  "cuda_available": false,
  "use_gpu": true
}
```

- `blocked_reason` — `null`, or why no download is offered: `unsupported_platform` (macOS), `not_packaged` (development), `no_nvidia`, `driver_too_old`, `gpu_too_old`.
- `gpu` — the first GPU `nvidia-smi` reports, or `null`.
- `state` — `not_installed`, `downloading`, `pending_restart` (with `pending`: `install` / `remove`), `active`, `error` (with `error`: the self-check's message), `stale` (installed for another PyTorch version).
- `cuda_available` — the running PyTorch can use the GPU (`config.DEVICE` is `cuda`): the pack is active, or a development `.venv` has CUDA PyTorch.
- `use_gpu` — the user's choice in Settings → GPU acceleration (`AppSettings`, on by default).
- `device` — the device of the next transcription job: `cuda` only if `cuda_available` and `use_gpu`, else `cpu`. `state` does not depend on `use_gpu`: a pack whose GPU is turned off stays `active`.
- `torch` — `torch.__version__` of the running backend.

### `PUT /gpu/device`

Body `{"use_gpu": false}`. Keeps the choice and returns the status of `GET /gpu`. It applies from the next transcription job on: the running one keeps its device, and the backend is not restarted.

### `POST /gpu/download`

Starts the download in a background thread and returns `{"job_id": "..."}`. Allowed in `not_installed`, `error` and `stale`.

- `409 {"detail": "<blocked_reason>"}` — the GPU does not qualify
- `409 {"detail": "already_downloading"}`
- `409 {"detail": "installed"}` — `active` or `pending_restart`

### `DELETE /gpu/download/{job_id}`

Cancels the download; nothing of it stays on disk. `404` for an unknown job.

### `WS /ws/gpu/{job_id}`

```json
{ "type": "progress", "phase": "download", "pct": 47, "downloaded": 1842000000, "total": 3920000000 }
{ "type": "progress", "phase": "install" }
{ "type": "heartbeat" }
{ "type": "done" }
{ "type": "cancelled" }
{ "type": "error", "message": "Not enough disk space: 11.8 GB needed, 5.0 GB free" }
```

Heartbeats every 15 s, as for model downloads. Any number of connections may follow one download, each from the latest event at the time it connects: a connection that drops loses nothing for the next one. A finished download keeps its final event for the last 16 downloads, so a connection after the end still gets how it ended. An unknown job gets `{"type": "error", "message": "Unknown job"}`.

### `DELETE /gpu/pack`

- `{"result": "removed"}` — a download not yet applied was deleted; nothing to restart
- `{"result": "restart"}` — the installed pack is removed at the next backend start (`pending_restart`, `pending: "remove"`)
- `404` — nothing installed; `409` — a download is running

### `POST /gpu/restart`

Asked by the app before it restarts the backend to apply a download or a removal.

- `{"status": "ready"}` — restart now; the queue starts no new job and resumes after the restart if it was running
- `{"status": "waiting", "reason": "recording" | "model_download" | "gpu_download" | "transcription"}` — ask again later; for `transcription` the running job finishes and no other job starts
- `409` — nothing to apply (`state` is not `pending_restart`); a restart prepared earlier is dropped and the queue goes on

Holding the queue lasts 30 s from the last request: if the app stops asking (its restart failed, the window was closed), the queue goes on and the next start is an ordinary one.

---

## Transcripts

### `GET /transcripts`

Returns all transcripts for the sidebar, newest recording first.

```json
[
  {
    "id": 1,
    "title": "team_standup",
    "created_at": "2026-05-14T10:30:00",
    "started_at": null,
    "ended_at": null,
    "section": "Today",
    "status": "draft",
    "opened": false,
    "pinned": null,
    "has_note": false,
    "edited_segments": 0,
    "event_title": null,
    "speakers": ["385dbc1d-ec85-4486-9b91-f80b7dfdf1ca"],
    "diarized": true,
    "has_speech": true,
    "language": "en",
    "duration": "14 min"
  }
]
```

`created_at` is the date of the recording, which `section` and the order go by: when a live recording started, otherwise when its transcript was saved. `started_at` and `ended_at` are when a live recording started (its first track) and was stopped, local time with its UTC offset (`"2026-12-09T15:30:00+01:00"`); `null` for an import and for recordings made before they were kept. `speakers` is a list of speaker UUIDs (may include unrecognized ones without a display name). `opened` is false until the user opens the transcript (`POST /transcripts/{id}/opened`), and again after Mark as unread (`DELETE /transcripts/{id}/opened`); transcripts that existed before the flag count as opened. `pinned` is the recording's place in Pinned, the smallest on top, and `null` for one not pinned (`POST /transcripts/pinned`); the numbers say only the order. `has_note` is true when the recording has a note (`GET /transcripts/{id}/note`). `edited_segments` counts the segments the user corrected, their speaker or text (`speaker_edited` or `text_edited` in `GET /transcripts/{id}`); Transcribe again says they go. `event_title` is the title of the calendar event the recording is linked to, `null` without one (`event` in `GET /transcripts/{id}`). `diarized` is false for a recording transcribed without speakers, and `has_speech` false for one without segments; `language` is the recording's, as in `GET /transcripts/{id}`. With them, Identify speakers can be offered, and the models it needs checked, without loading the recording.

### `GET /transcripts/{id}`

Full transcript with segments.

```json
{
  "id": 1,
  "audio_path": "files/team_standup.wav",
  "language": "en",
  "status": "draft",
  "title": "team_standup",
  "diarized": true,
  "started_at": null,
  "ended_at": null,
  "event": null,
  "segments": [
    {
      "start": 0.0, "end": 4.2, "text": "Good morning everyone.",
      "speaker_raw": "SPEAKER_00",
      "speaker_resolved": "385dbc1d-ec85-4486-9b91-f80b7dfdf1ca",
      "unassigned": false,
      "speaker_edited": false,
      "text_edited": false
    }
  ]
}
```

`started_at` and `ended_at` are as in `GET /transcripts`. `event` is the calendar event the recording is linked to, as `PUT /transcripts/{id}/event` returns it, or `null`. `speaker_resolved` is the segment's speaker, matched or corrected by the user, always a UUID4 string (a diarization speaker with too little speech for a voice profile still gets its own UUID). Display names are resolved separately via `GET /speakers`.

`unassigned: true` marks a segment whose speaker was deleted (`DELETE /speakers/{id}`): `speaker_resolved` is `null` and its effective speaker is the pseudo-id `UNASSIGNED`, not `speaker_raw`. Assigning a speaker to it (single or bulk) clears the flag.

`speaker_edited` is true when the user set the segment's speaker, `text_edited` when they changed its text from what the job wrote ([Data Models → Corrections by hand](../data-models.md#corrections-by-hand)). Corrections made before the app kept them read as `false`.

### `GET /transcripts/{id}/audio`

The audio file of a recording, for the UI's player. Answers `Range` requests with `206`, so an audio element can seek. The path comes from the database only. Returns `404` for an unknown id, or when the recording has no file or its file is gone.

### `GET /transcripts/{id}/audio/mp3`

The audio of a recording as an mp3 (`audio/mpeg`), for [Export](../ui/electron/transcript.md#export). A recording whose file is an mp3 gets the file as it is. Any other (a live recording's wav, an imported flac, m4a or ogg, the sound of an imported video) is encoded by ffmpeg (`libmp3lame`, VBR quality 2, around 190 kbit/s; the first audio stream) into a temporary file in the system's temp folder, which is deleted once sent; nothing is written to the recordings folder (`app/services/audio_export.py`). The answer comes when the encoding is done, which for an hour of audio takes seconds to tens of seconds.

The temporary file is `sonorus-export-<tag>-<random>.mp3`, the tag made from the data folder (12 hex digits of the SHA-256 of `DATA_DIR`). A backend stopped while encoding leaves it behind; the next start removes the files of its own tag (`remove_orphan_exports()`, in the lifespan), and never those of another data folder, since a dev and a packaged backend may be exporting at the same time.

ffmpeg reports its progress twice a second (`-progress pipe:1`); the encoding has moved when the time encoded (`out_time_us`) or the bytes written (`total_size`) change. ffmpeg that has not moved for 60 seconds (`STALL_SECONDS`), as on a file that cannot be read, is killed, its temporary file deleted, and the answer is `500` with the detail `Encoding the audio stopped making progress`. A long recording on a slow machine is never cut off for the time it takes: an encoding many times faster than real time moves in every report. A minute and not less, so that a disk waking up or a busy machine does not stop an encoding that would have finished; Electron stops waiting only after 10 minutes without a byte, so the backend's limit comes first.

Returns `404` for an unknown id, or when the recording has no file or its file is gone, and `500` when ffmpeg is missing, cannot encode the file (detail `Could not encode the audio`) or stops making progress.

### `GET /transcripts/{id}/waveform`

Heights for the player's waveform: `bars` (1–2000) evenly over `start`…`end` seconds of the recording. `start` is `0` by default and `end` the end of the audio; past the end of the audio is silence.

```json
{ "levels": [0.0, 0.62, 1.0] }
```

Each level is from `0` (silence) to `1` (the loud part of the whole recording), so a quiet recording fills the height and a clip has the scale of its recording. The loudness comes from ffmpeg and is cached next to the audio ([Waveform](../services/Waveform.md)); the first request for a recording without the cache waits for it, a few seconds for three hours. Returns `404` for an unknown id or when the audio is gone, `422` for `bars` out of range or `end` not after `start`, `500` when ffmpeg cannot read the audio.

### `GET /transcripts/{id}/speaker-candidates`

For each speaker without a display name in the transcript, and for each possible match: the known speakers whose voice is closest, and a clip to hear the voice. Reads speaker memory only. Returns `404` for an unknown id.

A possible match is a named speaker recognized in this transcript with a similarity below `POSSIBLE_MATCH_CEILING` (`0.7`, `app/config.py`, compared as the rounded `score`) and not confirmed yet (`POST /transcripts/{id}/possible-matches/{speaker_id}/confirmed`). The similarity is the one `resolve()` matched them with, kept when the transcript was saved; transcripts made before it was kept have no possible matches.

```json
{
  "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb": {
    "candidates": [
      { "speaker_id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "name": "Alice", "score": 0.72, "suggested": true },
      { "speaker_id": "cccccccc-cccc-4ccc-8ccc-cccccccccccc", "name": "Carol", "score": 0.21, "suggested": false }
    ],
    "clip": { "start": 12.4, "end": 16.1, "text": "That was me." },
    "possible_match": false
  }
}
```

- `candidates`: up to three named speakers with a voice profile, most similar first. Empty when no speaker is named or the voice has no embeddings; the entry is still there.
- `score`: cosine similarity between the speaker's voice in this transcript (the embeddings of the diarization turns they hold most of, scaled to length 1 and weighted by turn duration, as for profiles) and the profile, rounded to two digits, not below 0.
- `suggested`: true only for the first candidate, when its `score` reaches `SPEAKER_SUGGESTION_THRESHOLD` (`app/config.py`).
- `clip`: a segment of this transcript chosen by `pick_voice_sample()` (see `GET /speakers/{id}/sample`), compared with the speaker's voice in this transcript. `null` when the audio file no longer exists.
- `possible_match`: true for a possible match. Its first candidate is the recognized speaker themselves, suggested, with the kept similarity as `score` (the one they were recognized with; the recording stays out of their profile until confirmed); then up to two other named speakers as above, none suggested.

Unassigned segments and named speakers that are not a possible match get no entry. A possible match assigned to someone else has no segments left here and drops out; undoing that assignment brings it back.

### `POST /transcripts/{id}/possible-matches/{speaker_id}/confirmed`

The user confirms a possible match: the speaker stops being one in this transcript, and this recording joins their voice profile (`CommitService.confirm_match()`; until now it was left out). No body. Segments are untouched. Calling it again is fine. Returns `204`, or `404` for an unknown transcript or when the speaker was not recognized from memory there (no kept similarity).

### `DELETE /transcripts/{id}/possible-matches/{speaker_id}/confirmed`

Undo of a confirmation: the speaker is a possible match again if their similarity is below the ceiling, and the recording leaves their voice profile again. No body. Returns `204`, or `404` as with `POST`.

### `PATCH /transcripts/{id}`

```json
{ "title": "Weekly sync" }
```

Renames the transcript. `title` is trimmed and must be 1–200 characters (`422` otherwise). Only transcript metadata changes — segments, speakers and the audio file are untouched. Returns `204`, or `404` for an unknown id. A transcript without a title is listed under its audio file name (`GET /transcripts`).

### `PUT /transcripts/{id}/event`

```json
{ "calendar_id": "8f0c…", "uid": "standup@example.com", "start": "2026-12-09T09:30:00+00:00" }
```

Links the recording to a cached calendar event (`GET /calendars/events`), in place of the one it had: Link to event and Change event in the editor. `start` tells the occurrence of a recurring event; any offset does. The recording keeps a snapshot of the event and its title stays as it is ([EventLinkService](../services/EventLinkService.md)). Returns the snapshot:

```json
{
  "calendar_id": "8f0c…", "calendar_name": "Work", "uid": "standup@example.com", "title": "Standup",
  "start": "2026-12-09T09:30:00+00:00", "end": "2026-12-09T10:00:00+00:00",
  "organizer": { "name": "Ann", "email": "ann@example.com" },
  "attendees": [{ "name": "Ann", "email": "ann@example.com" }, { "name": null, "email": "bob@example.com" }]
}
```

`404` for an unknown id, `409` when the event is not among the cached events (a refresh dropped it or its calendar was removed), `422` for a `start` without its offset.

### `DELETE /transcripts/{id}/event`

Unlinks the recording from its calendar event. Nothing links it again on its own: only a new live recording is linked, when its transcript is first saved. Returns `204`, also for a recording without an event, or `404` for an unknown id.

### `POST /transcripts/{id}/opened`

Marks the transcript as opened by the user. No body. Only this flag changes: speakers, segments and the title are untouched. Calling it again is fine. Returns `204`, or `404` for an unknown id. `GET /transcripts/{id}` does not set it, so loading a transcript for any other reason leaves it new. The UI calls it once a recording has loaded on the screen.

### `DELETE /transcripts/{id}/opened`

Marks the transcript as not opened, as Mark as unread in the recordings list asks. No body. Only this flag changes, as with `POST`; calling it again is fine. Returns `204`, or `404` for an unknown id. The transcript is listed as new until `POST /transcripts/{id}/opened`.

### `POST /transcripts/opened`

```json
{ "ids": [12, 15], "opened": true }
```

Marks several transcripts as opened (`true`) or not (`false`) at once, as Mark as read and Mark as unread do for recordings selected in the sidebar. Only this flag changes, as with `POST` and `DELETE /transcripts/{id}/opened`. Ids that are not there are skipped. `ids` holds at least one id. Returns `204`.

### `POST /transcripts/pinned`

```json
{ "ids": [12, 15], "pinned": true }
```

Pins several transcripts (`true`) or takes their pins away (`false`), as Pin and Unpin do in the header of a transcript and in the menu of the recordings selected in the sidebar. Newly pinned ones go on top of Pinned in the order of `ids`; one pinned already keeps its place. Only the pins change. Ids that are not there are skipped. `ids` holds at least one id. Returns `204`.

### `PUT /transcripts/pinned/order`

```json
{ "ids": [15, 12, 9] }
```

Sets the order of Pinned, top first, as dragging a pinned recording in the sidebar does. `ids` lists every pinned transcript once. Returns `204`, or `409` with `code` `pin_order_stale` when the list is not exactly the transcripts pinned now (one was deleted, pinned or unpinned since it was read); nothing changes then.

### `GET /transcripts/{id}/note`

The note of the recording:

```json
{ "content": { "type": "doc", "content": [] }, "updated_at": "2026-11-20T15:02:11.482113",
  "version": 17, "writer": { "kind": "editor", "name": null } }
```

`content` is the editor's document ([Note](../data-models.md#note)). `version` changes with every write and delete of any note and never comes back (one counter for all notes); a writer sends it back to refuse overwriting a change it has not seen. `writer` is who wrote the note last: `kind` `editor` (the app's editor), `mcp` (an agent through [MCP](mcp.md), `name` the agent where it is known) or `api` (anything else); `null` for a note stored before writers were kept. All four fields are `null` when the recording has no note, which is not an error. Returns `404` for an unknown id.

### `PUT /transcripts/{id}/note`

```json
{ "content": { "type": "doc", "content": [ … ] }, "version": 17, "writer": { "kind": "editor" } }
```

Stores the note, replacing the one the recording had, and announces it over [`WS /ws/events`](#ws-wsevents). `content` must be an object of `type` `"doc"` and at most 1 MB as JSON (`422` otherwise); the rest of it is kept as sent. Returns `200` with the new version:

```json
{ "version": 18, "updated_at": "2026-11-20T15:02:12.104733" }
```

`version` is the version the change was made from, `null` for a note made where there was none. When the note is no longer at it, nothing is written and the answer is `409`, with the version the note has now (`null`: it has none) for the writer to read it again and merge:

```json
{ "detail": "The note changed since this version: read it again", "code": "note_version_conflict", "version": 19 }
```

Left out, the note is written whatever it is now. `writer` is optional, `kind` `api` when left out. `404` for an unknown id. The UI always sends the version and deletes an empty note instead of saving it. Only the note changes: segments, speakers and speaker memory are untouched.

### `DELETE /transcripts/{id}/note`

The recording no longer has a note; announced over `WS /ws/events` if it had one. No body. Query: `version`, checked as for `PUT` (`409` when the note is no longer at it), and `writer_kind`, `writer_name`. Calling it again is fine. Returns `204`, or `404` for an unknown id.

### `DELETE /transcripts/{id}`

Deletes the recording's job first, if it has one (a running one is stopped), keeping the audio for the recording. Then deletes transcript, all its segments and its note, then calls `CommitService.recompute_or_remove()` for every speaker that appeared in it: the deleted audio no longer contributes to their stored embeddings, and unnamed speakers left without segments are removed from memory. If the transcript's audio file is inside `$SONORUS_DATA_DIR/recordings/` (a live recording or the copy of an imported file) and no other transcript references it, the file is deleted too; the user's original imported file elsewhere on disk is never touched (a symlink is removed as a link). Returns `204`, or `404` for an unknown id.

### Editing a recording in the queue

While a recording has a job (`transcribe_again` or `identify_speakers`) that waits or runs, its text and speakers stay as they are, since the job replaces them: editing or deleting a segment, a speaker assignment or its undo, and confirming a possible match or taking that back answer `409 transcript_busy` (`"This recording is in the transcription queue. Wait until it is done."`). Its title and note can be changed. A failed job holds nothing: the recording is as it was and can be edited, while the job stays its one job until it is retried (and holds it again) or deleted.

### `POST /transcripts/{id}/transcribe-again`

```json
{ "whisper_model": "large-v3", "language": "de", "diarize": true }
```

Queues the recording to be transcribed again, with the fields of `POST /queue/jobs` (all optional, same defaults) and the same model guards (`400`, same codes). Returns the job (`kind: "transcribe_again"`). `404` unknown recording, `409 transcript_busy` if it has a job already, `400 audio_not_found` if its audio is gone.

When the job is done the recording's segments, speaker matches, language and `diarized` are replaced in one transaction with the job's removal; its id, title, note, opened flag, pin and creation time stay. Text edits and speaker corrections of the old version go. Speakers are resolved against memory while the old version still feeds the profiles, so the same voices find the same speakers. Then `CommitService.commit_replaced()`: speakers of the old version missing from the new one are recomputed as after deleting a recording, the recognized ones as after any job. A failed job leaves the recording as it was.

### `POST /transcripts/{id}/identify-speakers`

No body. Queues a recording transcribed without speakers (`diarized: false`) to have them identified (`kind: "identify_speakers"`). The job runs no Whisper: the recording's own text, edits included, is aligned again in its language, then diarized, and the segments are replaced as above, now `diarized: true`. The text stays word for word; a sentence may be cut where its speaker changes.

It needs the diarization model and the alignment model of the recording's language, not a Whisper model: `400 diarization_model_missing` or `alignment_model_missing`. `409 transcript_already_diarized` for a recording with speakers, `409 transcript_without_language` for one without speech, `409 transcript_busy`, `404` unknown recording.

### `POST /transcripts/transcribe-again`

```json
{ "ids": [12, 15, 18], "whisper_model": "large-v3", "language": null, "diarize": true }
```

`POST /transcripts/{id}/transcribe-again` for several recordings with the same settings, as Transcribe again in the menu of recordings selected in the sidebar asks: all or none. The models are checked once, then every recording; only when all can be queued are the jobs added, in the order of `ids`, at once. Returns the jobs in that order. A refusal names the recording it is about (`400 audio_not_found`: `The audio of "Weekly sync" could not be found.`, `409 transcript_busy`: `"Weekly sync" is in the transcription queue already.`), and nothing is queued; `404` if one is not there. An id given twice counts once. `ids` holds at least one id.

### `POST /transcripts/identify-speakers`

```json
{ "ids": [12, 15] }
```

`POST /transcripts/{id}/identify-speakers` for several recordings, all or none, as above: the refusals of one name it (`Speakers of "Weekly sync" were identified already.`), each language's alignment model is checked, and the jobs are added in the order of `ids`.

### `POST /transcripts/delete`

```json
{ "ids": [12, 15, 18] }
```

Deletes several transcripts at once, as Delete in the menu of recordings selected in the sidebar asks. What goes is what `DELETE /transcripts/{id}` deletes for each: their jobs first, then the transcripts in one transaction: all of them or, on an error, none. Each speaker who appeared in any of them is recomputed once, after all are gone, and a recording of the app is deleted once no remaining transcript references it, also one the deleted transcripts shared. An id that is not there counts as already deleted, and one given twice counts once. `ids` holds at least one id. Returns `204`.

### `PATCH /transcripts/{id}/segments/{start}/text`

```json
{ "text": "Good morning everyone." }
```

Highlights keep the words left as they were ([Highlight](../data-models.md#highlight)). The first change keeps the job's text, and the segment reads `text_edited` until its text is the job's again. Returns `204`.

### `POST /transcripts/{id}/speaker-assignments`

A transcript with `diarized: false` has no speakers to assign: `409 transcript_not_diarized`.

Gives the listed segments one speaker, all or none. The UI uses it for a turn, a paragraph and all segments of a voice.

```json
// An existing speaker:
{ "segment_starts": [12.5, 18.0], "speaker_id": "385dbc1d-ec85-4486-9b91-f80b7dfdf1ca" }

// A new speaker (creates a UUID with this display name):
{ "segment_starts": [12.5, 18.0], "speaker_name": "Carol", "color_index": 2, "speaker_handle": "carol.k" }
```

Exactly one of `speaker_id` (a UUID4 of a known speaker — one with a voice profile or a display name) or `speaker_name` (1–128 chars, trimmed) must be provided, otherwise `400`. Optional `color_index` (`0`–`4`) sets the new speaker's palette color; it is only accepted together with `speaker_name` and inside the palette, otherwise `400`. Without it a color is assigned automatically. Optional `speaker_handle` gives the new speaker a handle set by hand, by the rules of `PATCH /speakers/{id}`; it too is only accepted with `speaker_name`, otherwise `400`, and without it the speaker gets the handle made from the name. A taken or invalid handle is refused (`409` `handle_taken`, `400` `handle_invalid`) before anything changes. Optional `speaker_email` gives the speaker, existing or new, an email address too, such as that of an invitee of the recording's event; it is refused as in [Speaker emails](#speaker-emails) before anything changes, and an existing speaker without a name cannot get one (`email_needs_name`). An empty list is `422`. An unknown transcript or a start with no segment is `404`, and then nothing changes and no speaker is created. Returns `200`:

```json
{ "speaker_id": "385dbc1d-ec85-4486-9b91-f80b7dfdf1ca", "email_added": false, "edited_segment_starts": [18.0] }
```

`email_added` is `true` when `speaker_email` was given to the speaker now, `false` without one or when the speaker had it already. `edited_segment_starts` are those of the segments whose speaker the user had set before, for the undo to give back.

The segments change in one transaction, their flag `unassigned` clears and they are marked `speaker_edited`. Then `commit_speaker` recomputes the new speaker and `release_speaker` each previous one: a named speaker left with no voice to compute from loses the profile (the given-away voice) but keeps the name, an unnamed one with no segments left is removed.

### `POST /transcripts/{id}/speaker-assignments/undo`

Puts segments back under the speaker they had before an assignment. A reverse assignment would not do: the speaker given back may be a voice the assignment removed from memory, and a new speaker it created would stay behind.

```json
{
  "segment_starts": [12.5, 18.0],
  "speaker_id": "385dbc1d-ec85-4486-9b91-f80b7dfdf1ca",
  "created_speaker_id": "7f0c2c54-1f5d-4b53-8a0e-6c7b2f0a9d11"
}
```

- `speaker_id`: who had the segments, a UUID4 or `"UNASSIGNED"`, otherwise `400`. It need not be in memory, since the assignment may have removed the voice.
- `created_speaker_id`: optional, the speaker the assignment made.
- `added_email`: optional, the `speaker_email` the assignment gave (`email_added`). It is taken from whoever holds it among the speakers who had the segments after the assignment, never from `speaker_id`.
- `edited_segment_starts`: optional, the assignment's own answer. These segments stay marked `speaker_edited`, the others are not any more.
- A start with no segment is skipped: it was deleted since the assignment.
- A transcript with `diarized: false` had no assignment to undo: `409 transcript_not_diarized`, and nothing changes.

`CommitService.undo_assignment()` recomputes `speaker_id`, which brings back a removed voice, and then each speaker who held the segments. A speaker from `created_speaker_id` with no segments left is removed, or the undone voice would stay as their profile and catch the same voice in the next recording. A named speaker left with nothing to compute a voice from keeps the name and color and loses the profile. The color of a voice brought back may differ from the one it had; it shows only once the voice gets a name.

Returns `204`, or `404` for an unknown transcript.

### `DELETE /transcripts/{id}/segments/{start}`

Deletes one segment, then calls `recompute_or_remove()` for its speaker (same rules as transcript deletion). Its words leave the highlights. Returns `204`.

### `GET /transcripts/{id}/highlights`

The highlights of a transcript in reading order ([Highlight](../data-models.md#highlight)), each in pieces, one per segment it lies in; `404` for an unknown transcript.

```json
[
  {
    "id": 7,
    "comment": "Check the date\nwith Ivan",
    "pieces": [
      { "segment_start": 12.5, "first_word": 4, "last_word": 5 },
      { "segment_start": 18.0, "first_word": 0, "last_word": 1 }
    ]
  }
]
```

A word is a run of characters other than white space, numbered from 0 in the segment's text; `comment` is `null` without one.

### `POST /transcripts/{id}/highlights`

```json
{ "from": { "segment_start": 12.5, "word": 4 }, "to": { "segment_start": 18.0, "word": 1 } }
```

Highlights the words from `from` to `to`, ends included, in either order. Highlights it overlaps or touches become one with it: the id of the first, their comments joined. Returns `200` with the highlights and the id of the one that covers the words:

```json
{ "id": 7, "highlights": [ ... ] }
```

`404` for an unknown transcript, segment or word.

### `POST /transcripts/{id}/highlights/remove`

The body of `POST /transcripts/{id}/highlights`. Takes the words out of the highlights: what is left of one keeps its comment in its first part. Returns `200` with the highlights.

### `PATCH /transcripts/{id}/highlights/{highlight_id}`

```json
{ "comment": "Check the date\nwith Ivan" }
```

Sets the comment, plain text; `null` or blank clears it. Returns `204`, `404` for an unknown highlight.

### `DELETE /transcripts/{id}/highlights/{highlight_id}`

Deletes the highlight and its comment. Returns `204`, `404` for an unknown highlight.

While the recording is in the queue the four routes that change highlights refuse with `409 transcript_busy`, as edits of its text do: a job replaces its segments.

---

## Search

### `GET /search`

Recordings found by the text of their segments, their title (the audio file's name when they have none) and their note ([SearchService](../services/SearchService.md)). The MCP server's search tool and the app's search use it.

| Parameter | |
|---|---|
| `q` | The query, at least two characters. See below. Without it, or shorter, a search with `speaker`, `from` or `to` and no `recording_id` lists the recordings the filters keep; with none of them it is refused. |
| `speaker` | The handle of a named speaker, with or without `@`, in any case: only their segments, and titles and notes only of recordings they speak in. |
| `from`, `to` | `YYYY-MM-DD`, inclusive, compared with the local date of the recording's `created_at` (when a live recording started, otherwise when its transcript was saved). |
| `recording_id` | Only this recording; `offset` then pages through its hits instead of through recordings. |
| `limit` | Recordings per page, 1–100, default 20. |
| `offset` | Recordings to skip (hits to skip with `recording_id`), default 0. |
| `hits_per_recording` | Hits returned per recording, 1–50, default 3. |
| `sort` | `relevance` (the default): the recordings most about the query first; `newest`: the newest first. No effect with `recording_id`. |

**Query.** Words side by side must all be found. `AND`, `OR` and `NOT` in capitals are operators; in lowercase they are words. Parentheses group: `(budget OR estimate) AND november`. `"a phrase"` is found word for word. Every word is found by its beginning (`budget` finds `budgets` and `budgetary`), with no other forms of a word: `бюджета` does not find `бюджет`, search for the shorter stem. Case does not matter and Ё is Е. A match lies within one segment, one title or one block of a note (a paragraph, heading or list item); a phrase split between two segments is not found.

```json
{
  "total_hits": 6,
  "total_recordings": 3,
  "recordings": [
    {
      "recording_id": 12, "title": "Weekly sync", "created_at": "2026-11-12T15:30:00",
      "duration_sec": 3540.2, "hit_count": 3,
      "hits": [
        { "kind": "segment", "start": 10.0, "end": 14.0,
          "speaker_id": "4f9c0c1e-…", "speaker_name": "Maria", "speaker_handle": "maria", "unassigned": false,
          "snippet": "We went over the budget and the estimate", "highlights": [[17, 23]], "block": null },
        { "kind": "note", "start": null, "end": null,
          "speaker_id": null, "speaker_name": null, "speaker_handle": null, "unassigned": false,
          "snippet": "Agree the budget with Peter", "highlights": [[10, 16]], "block": 2 }
      ]
    }
  ],
  "speakers": [ { "id": "4f9c0c1e-…", "name": "Maria", "handle": "maria" } ]
}
```

- Recordings come most relevant first, or newest first with `sort=newest`; equal scores newest first. Relevance weighs where a hit is (a title most, then a block of the note, then a segment), whether its words are whole or only the beginning of longer ones, and how many hits the recording has against how long it is ([Relevance](../services/SearchService.md#relevance)). The hits of a recording come in its order whatever the sort: the title, the segments by time, then the note's blocks. `hit_count` counts every hit of the recording, `total_hits` and `total_recordings` every hit and recording of the search, not only those on the page.
- `kind` is `title`, `segment` or `note`. A segment hit has its time and speaker; an unnamed speaker has an id and no name, a segment of no speaker is `unassigned` with no id. A note hit is one block of the note, with a speaker mention read as the speaker's name now and a timecode as `[12:34]`. Its `block` is the place of that block among the note's non-empty text blocks (paragraphs, headings, code blocks, the paragraphs of list items and quotes), from 0, so the app can scroll to it; other hits have `null`.
- `snippet` is the text as written; one longer than 30 words is cut to 30 words around the first match, with `…` where it was cut. `highlights` are `[start, end)` positions of the matches in `snippet`.
- `speakers` lists named speakers (at most 10) with a word of their name, or their handle, starting with a word the query looks for, whether or not anything was found: the app offers them as a filter.

**Filters alone.** Without a query (`q` missing, empty or shorter than two characters), with `speaker`, `from` or `to` and no `recording_id`: every recording the filters keep, newest first whatever `sort`, in the same form with `hit_count` 0 and no `hits`; `total_hits` is 0 and `speakers` empty. `speaker` keeps the recordings with a segment of the speaker. `limit` and `offset` page through them as through the recordings of a search.
- `400` with a one-line `detail` saying what to fix for a query that cannot be searched (empty, shorter than two characters, an unclosed quote or parenthesis, an operator without words on both sides, a query of `NOT` only), an unknown handle or a wrong date; `404` for an unknown `recording_id`; `422` for a limit out of range or a `sort` other than `relevance` and `newest`.

## Speakers

### `GET /speakers`

Returns **every** speaker: those with a voice profile (`speaker_embeddings`), a display name (`speaker_names`), or segments assigned to them. `name` is `null` for unrecognized (unnamed) speakers. Named speakers come first, sorted by name (case and surrounding spaces ignored); unnamed ones follow, most recently seen first. Speakers that tie, such as two with the same name, keep one order between calls: the most recently seen first, then by id.

```json
[
  {
    "id": "385dbc1d-ec85-4486-9b91-f80b7dfdf1ca",
    "name": "Alice",
    "handle": "alice",
    "handle_manual": false,
    "color_index": 2,
    "photo": "3f2a9c0e5b7d4e1f8a6b2c9d0e1f2a3b.jpg",
    "emails": ["alice@example.com"],
    "segments": 14,
    "transcripts": 3,
    "duration_sec": 312.4,
    "last_seen": "2026-09-27T10:15:02.123456"
  }
]
```

`color_index` is an index (0–4) into the fixed 5-entry palette of speaker colours (`ui/src/styles/speaker-colors.ts`, `--color-speaker-1…5` in `tokens.css`). Assigned once when the speaker is first saved, using the least-used palette slot to minimize collisions; the user can change it with `PATCH /speakers/{id}`. Stored in `speaker_meta` (schema v3).

`handle` is the speaker's unique handle (`@` is not part of it), `null` for an unnamed speaker: every speaker with a name has one and only they do. `handle_manual` is `true` for a handle set by hand, which stays when the name changes; otherwise the handle follows the name. See [Speaker handles](#speaker-handles).

`photo` is the file name of the speaker's photo, `null` without one; only a named speaker has a photo. It changes with every upload, so `GET /speakers/{id}/photo?v=<photo>` is a new address for a new photo. See [Speaker photos](#speaker-photos).

`emails` are the speaker's email addresses, sorted, `[]` without any; only a named speaker has them. See [Speaker emails](#speaker-emails).

`segments`, `transcripts`, `duration_sec` (sum of segment lengths) and `last_seen` (`created_at` of the newest recording, as in `GET /transcripts`) count segments whose `speaker_id` is this speaker; unassigned segments are not counted. The editor keeps only the named rows (`buildKnownMap`, `namedSpeakers` in `utils.js`).

### `POST /speakers`

Creates a named speaker that no recording has yet: New speaker in the Speakers window.

```json
{ "name": "Dana Scully", "handle": "dana", "color_index": 2 }
```

- `name` — required, 1–128 chars, trimmed; need not be unique.
- `handle` — optional, a handle set by hand as in `PATCH /speakers/{id}`; left out or `""`, the one made from the name. The refusals of `PATCH` (`handle_invalid` 400, `handle_taken` 409) come before anything is created.
- `color_index` — optional, `0..4`, otherwise `400`; left out, the least used colour.

Returns `201` with the new `GET /speakers` row: no segments, no recordings, an empty `last_seen`. Only `speaker_names` and `speaker_meta` are written. With no segments there is no voice profile, so the speaker is not recognized in new recordings until segments are assigned to them in the editor (`POST /transcripts/{id}/speaker-assignments` with their `speaker_id`) and `CommitService` computes one. A photo is added afterwards with `PUT /speakers/{id}/photo`. Not refused while the queue transcribes or a recording runs, as an assignment that creates a speaker is not.

### `PATCH /speakers/{id}`

Changes the display name, color, handle and/or emails. At least one field is required.

```json
{ "name": "Alice Ivanova", "color_index": 3, "handle": "alice.i" }
```

- `name` — 1–128 chars, trimmed. Names need not be unique: two people named "Alice" are two speaker ids. The UI marks speakers that share a name. A new name moves a handle that was not set by hand: it becomes the one made from the new name.
- `color_index` — `0..4`, otherwise `400`.
- `handle` — a handle set by hand: a leading `@`, spaces around and the case do not matter (it is kept in lowercase). `""` goes back to the handle made from the name. A refusal changes nothing, the name included:

| Condition | Status | `code` | `detail` |
|---|---|---|---|
| Not a handle | `400` | `handle_invalid` | `"Use lowercase Latin letters, digits, dots, hyphens and underscores, up to 32, starting with a letter or a digit."` |
| Another speaker has it, in any case | `409` | `handle_taken` | `"@alice is taken by Alice Smith."` |
| The speaker has no name and gets none | `400` | `handle_needs_name` | `"Give the speaker a name first."` |

- `emails` — the speaker's addresses, the whole list in place of the one kept, at most 50; `[]` removes them all. Refused as in [Speaker emails](#speaker-emails), before anything changes, the name included.

Works for any speaker listed by `GET /speakers`, including one that only has segments (naming it makes it recognized and gives it a handle). A `name`, new or the same, then has `CommitService.commit_speaker()` recompute the speaker's voice profile from their segments with embeddings, as an assignment in the editor does: a voice no job recognized has segments but no profile, and without one the next recording would not recognize the speaker. A speaker with no such segments gets no profile. `color_index`, `handle` and `emails` alone never touch the profile. Returns `200` with the updated `GET /speakers` row, `400` for an empty body, `404` for an unknown id.

### Speaker handles

A handle is the speaker's unique id for people, as in `@ivan.petrov`, next to a display name that may repeat. The backend alone makes handles (`app/services/speaker_handle.py`):

- **Format**: lowercase Latin letters, digits, `.`, `_` and `-`, 1–32 characters, starting with a letter or a digit. Unique among all speakers whatever the case; the database keeps it so (a unique index on `speaker_meta.handle`).
- **From the name**: the first word is the first name and the last word the last name; the words between are left out, and a single word is the handle by itself. Cyrillic goes by the Russian passport scheme (ж → zh, х → kh, ц → ts, ч → ch, ш → sh, щ → shch, ю → yu, я → ya, й → i; ь and ъ are dropped), other Latin letters lose their accents, and anything else is dropped. A name with no Latin letter left gives `speaker`.
- **Handle format**: `first.last` (`ivan.petrov`, the default), `f.last` (`i.petrov`) or `first.l` (`ivan.p`). It applies to handles made from now on: changing it changes no handle already given.
- **Taken**: a handle made from a name that another speaker has gets the smallest free number from 2 on its end: `ivan.petrov2`, `ivan.petrov3`. A number freed by a deleted speaker is used again.
- **Who gets one**: a speaker gets a handle with a name, and keeps it until they are deleted or the data is reset. A database of a release before handles gives every named speaker one when it is brought up, the one heard first (the earliest transcript) without a number.

#### `GET /speakers/handle-suggestion?name=…&exclude=…`

The handle a speaker named `name` gets now, numbered if taken: `{"handle": "ivan.petrov2"}`. `exclude` (optional) is a speaker whose own handle counts as free, for a speaker being renamed. Changes nothing.

#### `GET /speakers/handle-format` and `PUT /speakers/handle-format`

`{"format": "first.last"}` — the handle format, kept in `_meta` (`handle_format`). `PUT` takes the same body; another value is `422`. Delete all data keeps it, as it is a preference.

### Speaker emails

A speaker may have email addresses, to be known among the invitees of a calendar event (`app/services/speaker_memory_service.py`, table `speaker_emails`). They are metadata: recognition never reads them.

- **Format**: kept trimmed and in lower case, at most 254 characters, with one `@` and something on both sides, no spaces.
- **One owner**: an address belongs to one speaker, whatever the case.
- **Who has them**: named speakers only. Removing a speaker removes their addresses, a merge moves them to the speaker who stays, and Delete all data clears them.

| Condition | Status | `code` | `detail` |
|---|---|---|---|
| Not an address | `400` | `email_invalid` | `"Enter an email address such as name@example.com."` |
| Another speaker has it | `409` | `email_taken` | `"alice@example.com is used by Alice Smith."` |
| The speaker has no name and gets none | `400` | `email_needs_name` | `"Give the speaker a name first."` |

### Speaker photos

A named speaker may have a photo, shown in their avatar instead of the initials. The UI crops and scales it (a 256 px square JPEG) and uploads it; the backend is the only writer of `$SONORUS_DATA_DIR/speaker_photos/` and keeps the file name in `speaker_meta.photo` (schema v5). A photo never touches the voice profile.

#### `PUT /speakers/{id}/photo`

The raw body is the picture, with `Content-Type` `image/jpeg`, `image/png` or `image/webp`. Replaces the speaker's photo (the old file is deleted) and returns `200` with the updated `GET /speakers` row. A refusal stores nothing:

| Condition | Status | `code` / `detail` |
|---|---|---|
| Another type, or bytes that are not the image the type says | `415` | `"Unsupported photo type: image/gif"`, `"The file is not a JPG image"` |
| Larger than 2 MB | `413` | `"The photo is larger than 2 MB"` |
| The speaker has no name | `400` | `photo_needs_name`, `"Give the speaker a name first."` |
| Unknown id | `404` | |

#### `DELETE /speakers/{id}/photo`

Removes the photo and its file; returns `200` with the updated row (`"photo": null`), `404` for an unknown id.

#### `GET /speakers/{id}/photo`

The file, with its image type and `Cache-Control: private, max-age=31536000, immutable`: the UI asks for `?v=<photo>`, which changes with the photo. `404` when the speaker has no photo.

### `DELETE /speakers/{id}`

Deletes a speaker through `CommitService.delete_speaker()`: every segment assigned to it becomes **unassigned** (`speaker_id = NULL`, `unassigned = 1`), its mentions in notes become plain text with the name it had ([Data Models → Note](../data-models.md#note)), then its embedding, names, color, handle and photo (the file too) are removed. Future recordings no longer match the deleted voice.

```json
{ "segments": 12, "transcripts": 3 }
```

Returns the number of segments and transcripts that became unassigned, `404` for an unknown id, and `409` while a transcription job or a live recording is running (the running job holds its own memory snapshot and would write the profile back when it commits). Queued jobs do not block it: they resolve speakers when they run.

### `POST /speakers/{id}/merge`

Merges the speaker into another who turned out to be the same person, through `CommitService.merge_speaker()`. Body: `{ "into_id": "<speaker id>" }`, the speaker who stays.

Every segment of the merged speaker, in every recording, goes to `into_id`, and so do its possible matches (one per recording: the higher score, confirmed if either was) and its mentions in notes. `into_id` keeps their name, handle, colour and photo, and gets the merged speaker's emails; one without a name takes the merged speaker's, handle and photo included. The merged speaker is then removed, its handle freed and, when `into_id` had a name, its photo file deleted. `into_id`'s voice profile is recomputed from all their segments. There is no undo.

```json
{ "speaker": { "id": "…", "name": "Mark Ellis", "handle": "mark.ellis", "segments": 52, "transcripts": 10, "…": "…" }, "segments": 12, "transcripts": 3 }
```

`speaker` is `into_id` as `GET /speakers` lists them after the merge; `segments` and `transcripts` count what moved. `400` with code `merge_into_self` when `into_id` is the speaker itself, `404` when either is unknown, and `409` while a transcription job or a live recording is running, as for `DELETE /speakers/{id}`. A refusal changes nothing.

### `GET /speakers/{id}/sample`

A segment to play as the speaker's voice sample. Optional `?transcript_id=` limits it to one transcript.

```json
{ "transcript_id": 7, "audio_path": "/home/user/rec/weekly.wav", "start": 9.0, "end": 15.0, "text": "Yes, first item is the release." }
```

Chosen by `pick_voice_sample()` (`app/services/voice_sample.py`): only segments whose audio file still exists; segments of at least 2 s are preferred; among them the one whose embedding is closest to the speaker's voice profile, or the longest one when there is no profile or embedding. Returns `404` for an unknown speaker or when none of its recordings is available on disk.

### `GET /speakers/{id}/transcripts`

Transcripts in which the speaker has segments, newest recording first (`created_at` as in `GET /transcripts`). `has_audio` is false when the recording's audio file is gone, so a sample from it cannot play. `404` for an unknown speaker.

```json
[
  { "id": 7, "title": "Weekly sync", "created_at": "2026-09-27T10:15:02", "segments": 5, "duration_sec": 48.2, "has_audio": true }
]
```

---

## Data

### `POST /data/reset`

Deletes all user data and returns the backend to an empty library:

- every transcription, segment and note (`transcriptions`, `segments`, `speaker_matches`, `notes`);
- every speaker, **named ones included** — `speaker_embeddings`, `speaker_names`, `speaker_meta`;
- the contents of `$SONORUS_DATA_DIR/recordings/` (live recordings and copies of imported files);
- the contents of `$SONORUS_DATA_DIR/speaker_photos/` (speaker photos);
- every job in the transcription queue;
- the backend's own settings (`app_settings`, [AppSettings](../services/AppSettings.md)): the [MCP server](mcp.md) is off again;
- the events of every calendar, with their refresh time and error ([Calendars](#calendars)). The calendars stay, with their addresses in Electron and the copies of their files; the app refreshes them right after.

The API memory singleton is emptied too, including its pending dirty sets, so a later `save()` cannot write old speakers back. The schema and its version, `_meta`, the copy made before the first migration (`speaker_memory.db.before-migration`), downloaded models and `settings.json` are kept. The user's original imported files outside the data directory are never deleted; symlinks inside the cleared directories are removed as links without touching their targets.

```json
{ "transcripts": 2, "speakers": 3, "files": 5 }
```

Returns `409` while a transcription job is running (pause the queue first) or a live recording runs (from `POST /audio/recording/start` until it is queued): the running job holds its own memory snapshot and would write its transcript and speakers back after the reset. The queue does not start a job while the reset runs.

---

## Integrations

### `GET /integrations/mcp` and `PUT /integrations/mcp`

`{"enabled": false}` — whether the [MCP server](mcp.md) at `/mcp` answers, kept in `app_settings` (`mcp_enabled`); off on a new installation. `PUT` takes the same body and answers with the value kept; a body without a boolean is `422`. The change applies to the next request to `/mcp`, without a restart.

`/mcp` itself is described on its own page, [MCP server](mcp.md); it is not in `/openapi.json`.

---

## Calendars

Calendars the user added and the cache of their events ([CalendarService](../services/CalendarService.md)). The address of a calendar never reaches the backend: Electron keeps it, fetches the feed and sends it (`PUT /calendars/{id}/feed`), or says why it could not (`POST /calendars/{id}/failure`). Every change sends `calendars_changed` over [`WS /ws/events`](#ws-wsevents). An unknown `id` is `404`.

### `GET /calendars`

In the order they were added:

```json
[{ "id": "8f1c…", "kind": "url", "name": "Work", "refreshed_at": "2026-12-09T12:00:00+00:00", "error": null, "events": 41 }]
```

`name` is `""` until the feed gives one (`X-WR-CALNAME`) or the user names it. `refreshed_at` is the last refresh that read the feed, `null` before the first. `error` is why the last refresh failed, `null` if it did not; the events of the refresh before stay. `events` is how many are kept.

### `POST /calendars`

`{"kind": "url", "name": null}` adds a calendar of an address: it has no events until Electron sends its first feed. `{"kind": "file", "feed": "BEGIN:VCALENDAR…", "name": null}` adds one from the text of an `.ics` file: it is read at once and copied to `$SONORUS_DATA_DIR/calendars/<id>.ics`; a text that is no calendar is `422` and adds nothing. A `file` without `feed` or a `url` with one is `422`. Answers the calendar.

### `PATCH /calendars/{id}`

`{"name": "Team"}`: the calendar keeps this name over its feed's. A blank name is `422`.

### `DELETE /calendars/{id}`

The calendar, its events and the copy of its file. `204`.

### `PUT /calendars/{id}/feed`

`{"feed": "BEGIN:VCALENDAR…"}`: the text Electron fetched, or of the file chosen again (the copy is replaced). The calendar's events become those of the feed, `refreshed_at` is now and `error` is cleared. A text that is no calendar is `422`; the events stay and `error` says so.

### `POST /calendars/{id}/failure`

`{"error": "HTTP 404"}`: why Electron could not fetch the feed, without the address. The events stay; the error is kept, cut to 200 characters.

### `POST /calendars/{id}/refresh`

A calendar of a file: its copy is read again, so the window of events moves on. `422` when the copy is gone or broken (the error is kept). A calendar of an address is `409`: Electron refreshes it.

### `GET /calendars/events?from=…&to=…`

The events of every calendar that overlap `[from, to)`, in order of start. Both are ISO 8601 times with their offset (`2026-12-01T00:00:00Z`); one without is `422`.

```json
[{ "calendar_id": "8f1c…", "uid": "review@google.com", "title": "Design review",
   "start": "2026-12-01T14:00:00+00:00", "end": "2026-12-01T15:00:00+00:00",
   "organizer": { "name": "Anna Smith", "email": "anna@example.com" },
   "attendees": [{ "name": "Anna Smith", "email": "anna@example.com" }, { "name": null, "email": "carl@example.com" }] }]
```

Each occurrence of a recurring event is a row of its own, with the same `uid`.

---

## Health

### `GET /health`

```json
{ "status": "ok", "data_dir": "/home/user/.config/sonorus", "packaged": true, "pid": 12345 }
```

- `data_dir` — the backend's `SONORUS_DATA_DIR`, absolute, symlinks resolved.
- `packaged` — `true` if the installed app started it (`SONORUS_PACKAGED=1`), `false` for dev mode and a manual `uvicorn`.
- `pid` — the backend's process id.

Electron reuses a backend already on port 8000 only if it is its own (same `data_dir`; in dev mode any backend with `packaged: false`) and stops such a backend by `pid` when it restarts it — see [Configuration](../environment/configuration.md#sonorus_data_dir).

---

## Dependency injection

All routers use FastAPI `Depends` with `lru_cache` singletons from `app/api/dependencies.py`. The services and the transcription queue are created at startup via FastAPI `lifespan` before any requests are accepted; the lifespan also starts the queue's worker and stops it on shutdown (a running job goes back to `waiting`).

```python
# tests override the singletons
from app.api.dependencies import get_memory_service, get_storage_service

app.dependency_overrides[get_storage_service] = lambda: TranscriptStorageService(db_path=str(tmp / "test.db"))
app.dependency_overrides[get_memory_service]  = lambda: SpeakerMemoryService(db_path=str(tmp / "mem.db"))
```

`tests/conftest.py` also replaces `get_transcription_queue` in every test with a paused queue on a temporary database, so no test touches the real `DB_PATH`. See [Testing](../testing/overview.md).
