---
sidebar_position: 2
---

# Configuration

Sonorus is configured through two layers:

- **Settings UI** — user-facing settings stored in `settings.json` (model choice, language, export format, etc.)
- **Environment variables** — low-level server configuration, primarily relevant in dev mode

---

## Settings UI

Accessible via the gear icon in the Electron app. Settings are read and written via IPC (`readSettings` / `writeSettings`) and stored in:

| Platform | Path |
|---|---|
| macOS | `~/Library/Application Support/sonorus/settings.json` |
| Windows | `%APPDATA%\sonorus\settings.json` |
| Linux | `~/.config/sonorus/settings.json` |

These are the paths of the installed app. Dev mode (`npm start`) uses `sonorus-dev` instead of `sonorus` — see [SONORUS_DATA_DIR](#sonorus_data_dir).

| Setting | Key | Description |
|---|---|---|
| Transcription language | `transcribeLang` | Whisper language code, or `"auto"` |
| Whisper model | `transcribeModel` | Default model ID (e.g. `"small"`, `"large-v3"`); `null` until a Whisper model is installed — there is no built-in default |
| Previous Whisper models | `transcribeModelHistory` | The last five default models, oldest first; a deleted default falls back to the latest one still installed |
| Live transcription | `liveTranscription` | Text of a recording while it records, by a light Whisper pass on the CPU; off by default |
| Live transcription model | `liveTranscriptionModel` | Whisper model ID of that pass, `"base"` by default |
| Interface scale | `scale` | Zoom factor in percent |
| Export: transcript | `exportTranscript` | The transcript in an export, on by default; off, the export is the note alone |
| Export: timestamps | `exportTimestamps` | Start times in an export, on by default |
| Export: speakers | `exportSpeakers` | Speaker labels in an export, on by default |
| Export: speakers by | `exportSpeakerLabel` | `"name"` (default) or `"handle"`; a speaker without a handle keeps their label |
| Export: notes | `exportNotes` | The note of the recording in an export, off by default |
| Export: highlights | `exportHighlights` | Highlighted words and their comments in an export, on by default |

---

## Environment variables

Used when the backend is started manually (`uvicorn ...`) or set by `electron/backend.js` when launching the packaged app.

| Variable | Default | Description |
|---|---|---|
| `SONORUS_DATA_DIR` | `.` (CWD) | Root directory for user data: models, database, audio, log. Set automatically to `app.getPath('userData')` when launched via Electron. |
| `VERBOSE` | `false` | If `true`, ML library warnings are printed. Useful for debugging. |
| `LOG_LEVEL` | `info` | Server log level: `debug`, `info`, `warning`, `error`, `off`. |
| `LOG_FILE` | — | If set, logs are also written to this file. For a backend started by hand: Electron does not pass it, and removes an inherited one — the backend Electron starts writes its log to stderr, which Electron puts in `sonorus.log` ([The app log](../ui/electron/overview.md#the-app-log)). |
| `SONORUS_PACKAGED` | — | `1` when the installed app started the backend (set by Electron); reported by `GET /health` as `packaged`. |
| `SONORUS_DEV_UI_ORIGIN` | — | One more origin the backend accepts, for the UI's dev server. Set by `npm run dev:ui`; ignored with `SONORUS_PACKAGED=1`. |
| `SONORUS_UI_DEV_URL` | — | Read by Electron, not the backend: the page the window loads in development. Set by `npm run dev:ui`; ignored by the installed app. |
| `SONORUS_LIFELINE` | — | `stdin`: the backend ends when its stdin reaches EOF, i.e. when the app that started it is gone ([How the backend ends](../ui/electron/overview.md#how-the-backend-ends)). Set by Electron; leave it unset for a backend started by hand. |
| `SONORUS_MIC_WATCH` | `1` | `0`: the backend does not watch which other apps hold a microphone, and no notification suggests a recording when a call starts ([MicActivityService](../services/MicActivityService.md)). The tests set it. |
| `DB_PATH` | `$SONORUS_DATA_DIR/speaker_memory.db` | Override the SQLite database path. |

### The device

`config.DEVICE` is `cuda` when PyTorch can use a GPU, otherwise `cpu`; `config.WHISPER_COMPUTE_TYPE_CUDA` is `int8_float16`, or `float16` on a GPU older than Turing. Both are worked out on first read (a module `__getattr__` in `app/config.py`), not when `app.config` is imported: finding them imports PyTorch, which takes most of a second, and the backend opens without it (see [Pipeline Process → The API process loads no ML libraries](../services/PipelineProcess.md#the-api-process-loads-no-ml-libraries)). The backend reads `DEVICE` in a background thread 2 s after it starts (`DEVICE_WARMUP_DELAY_S` in `app/api/main.py`), so Settings → GPU does not wait for PyTorch. Tests replace it with `monkeypatch.setattr(config, "DEVICE", …)` as any other setting.

The backend also sets `PYANNOTE_METRICS_ENABLED`, `OTEL_SDK_DISABLED`, `HF_HUB_DISABLE_TELEMETRY` and `DO_NOT_TRACK` itself, overriding any value you set — third-party telemetry stays off (see [Privacy](../privacy.md)).

### SONORUS_DATA_DIR

The most important variable for production deployments. All user data resolves relative to it:

```
$SONORUS_DATA_DIR/
  .models/
    whisper/          ← Whisper model weights
    alignment/        ← wav2vec2 alignment models
    hf/               ← Diarization model downloaded by earlier versions; no longer used
                        or removed (the app ships it, models/speaker-diarization-community-1)
  speaker_memory.db   ← Speaker memory + transcripts
  speaker_memory.db.before-migration
                      ← Copy made before a database of 0.3.2 or earlier was first brought
                        up to the migration chain; never removed by the app
  recordings/         ← Audio referenced by the DB: live recordings (sonorus-rec-*)
                        and copies of imported files (sonorus-import-*)
  speaker_photos/     ← Speaker photos, named in speaker_meta.photo
  sonorus.log         ← App log: main process + backend stderr (written by Electron)
  sonorus.log.1       ← The previous one, once a log grew over 5 MiB
  settings.json       ← App settings (written by Electron)
```

Electron sets `SONORUS_DATA_DIR` to `app.getPath('userData')`, in dev mode too, so models and the database go to the user data directory — not the project root. The installed app and dev mode keep their data apart (`electron/backend-identity.js`):

| Mode | Data directory |
|---|---|
| Installed app | `sonorus` in the OS app data folder: `~/.config/sonorus`, `~/Library/Application Support/sonorus`, `%APPDATA%\sonorus` |
| Dev mode (`npm start`) | `sonorus-dev` in the same folder: `~/.config/sonorus-dev`, … |
| Either, started with `--user-data-dir=<dir>` | `<dir>` |

The installed app's name differs only in case (`Sonorus`), which is the same folder on macOS and Windows, so dev mode sets its own folder before the app is ready. Data of an older dev setup stays in `sonorus`; to keep using it in dev mode, copy it once while nothing runs: `cp -r ~/.config/sonorus ~/.config/sonorus-dev`.

If a backend already answers on port 8000 when the app starts, Electron reuses it only if it is its own — `GET /health` reports the backend's data directory and whether the installed app started it:

- **Installed app** — reuses a backend serving its own data directory (e.g. one that outlived a crash). Any other backend — dev mode, another data directory, an older Sonorus or another program — stops the start with an error dialog naming what holds the port.
- **Dev mode** — reuses any Sonorus backend that the installed app did not start, e.g. one started manually with `uvicorn`; its `SONORUS_DATA_DIR` then applies. The installed app's backend stops the start with an error dialog.

Live recordings end up in the `recordings/` of the backend in use: the backend records them itself and is the only writer of that folder.

### No HuggingFace token

The app needs none: the diarization model ships with it (`models/speaker-diarization-community-1` next to `app/`) and every model it downloads is public, asked for without credentials. The backend reads no `.env` file and no `HF_TOKEN`; a `hfToken` an earlier version saved in `settings.json` is ignored. Set the variables above in the shell that starts the backend.

---

## VERBOSE flag

Controls ML library noise suppression. When `false` (default), suppression runs in two layers:

1. **Import-time** (`app/api/main.py`): suppresses pyannote/torchcodec warnings on module load.
2. **Inference thread** (`app/api/routers/transcription.py`): suppresses warnings emitted during the ML pipeline.

Loggers suppressed at runtime: `whisperx.*`, `lightning.*`, `pytorch_lightning`.

Set `VERBOSE=true` when debugging transcription or diarization issues.
