---
sidebar_position: 18
---

# Live Transcription

`app/services/live_transcription.py` (`LiveTranscription`) makes rough text of a live recording while it is recorded: the light pass. It is an option of the recording ([`POST /audio/recording/start`](../api/endpoints.md#post-audiorecordingstart) with `live_model`); the window turns it on from Settings → Models ([Settings](../ui/electron/settings.md#models)). The text only fills the wait: once the recording stops it is queued and transcribed in full as any other, and its transcript replaces the text. [Live Recording Service](./LiveRecordingService.md) starts and ends it.

---

## The child process

The pass runs in a child process of its own (spawned, with the lifeline of the [Pipeline Process](./PipelineProcess.md)), so a crash or a lack of memory never reaches the recording, and stopping it frees its memory at once. The child sees no GPU (`CUDA_VISIBLE_DEVICES` empty) and loads no PyTorch: `faster_whisper.WhisperModel` of the chosen size from the models folder only (`local_files_only`, `HF_HUB_OFFLINE`), int8, two CPU threads. A busy GPU, a game for instance, changes nothing, and the full transcription of the queue is paused while a recording runs anyway.

Phrases are cut by faster-whisper's own VAD (Silero, shipped in its package): the sound in hand is transcribed once a phrase is followed by 0.4 s of no speech, cut halfway into that silence; a run of 6 s without such a pause is cut at its widest gap (`next_cut()`). Sound with no speech is dropped, but its last second, where a word may begin. Each piece is transcribed with `beam_size=1` and without the text before it. With the language of the recording, or, for Detect automatically, the language of the first phrase with text, kept from then on. On an AMI meeting the text comes 1 to 6 s after it was said, and the child takes about a third of one core with the base model.

## Feeding it

The parent reads the tracks about once a second and sends the child what they gained (`LiveMix`, `app/services/live_audio.py`). Each capture's file grows while it records (as `LevelMeter` reads it, [Live Recording Service](./LiveRecordingService.md)); `TrackTail` resamples what it gained to mono 16 kHz, and `LiveMix` lays each file on the recording's time line where its capture started and adds them up. A muted source has no file then, so the mix holds silence; a new file of a switched source goes on from where it starts. The mix gives out only what every running capture has written, waiting for one that writes in bursts, but no more than 1.5 s behind the clock: a capture that writes nothing is silence from then. A file that ended is mixed whole.

The child is never let fall further than 60 s behind the recording: the parent drops the sound in between and goes on from a second before now, and a fragment `{start, end, "text": "", "skipped": true}` marks where text is missing.

## Its text

Fragments `{start, end, text}`, in seconds of the recording, go to `on_text` as they come; the service hands them to `TranscriptionQueue.recording_text()`, which sends them over `WS /ws/queue` ([Transcription Queue](./TranscriptionQueue.md)). At the stop, `finish()` sends what the tracks hold, before they are removed, and the child transcribes the rest while the tracks become one file; `result()` waits up to 10 s from the stop for it, then lets the child go and gives the whole text, which is kept with the job ([data model](../data-models.md#database-schema)).

States, in `live` of the snapshot's `recording`: `starting` (the model loads), `on`, `model_missing` (checked by `make_live_transcription()` in `app/api/dependencies.py`: a model not of the catalog or not downloaded) and `failed` with the reason (could not start, not enough memory, ended unexpectedly). The text made before a failure is kept.

---

## Source files

| File | Description |
|---|---|
| `app/services/live_transcription.py` | The child, where phrases are cut, the parent that feeds it |
| `app/services/live_audio.py` | The tracks mixed as they are written |
| `tests/test_live_transcription.py` | Phrase cuts; the parent with child stand-ins (`tests/live_workers.py`) |
| `tests/test_live_audio.py` | The mix on growing WAV files |
