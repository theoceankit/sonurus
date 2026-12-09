---
sidebar_position: 13
---

# Live Recording Service

`app/services/live_recording_service.py` (`LiveRecordingService`) runs a live recording from start to the queue. Nothing of a recording lives in a window: a window starts it (`POST /audio/recording/start`), shows it from the queue snapshot and stops it (`POST /audio/recording/stop`), so the recording goes on when the window is closed, and a new window shows it as live and can stop it. The API is described in [API Endpoints → Live recording](../api/endpoints.md#live-recording).

One instance (`get_live_recording_service()` in `app/api/dependencies.py`) holds at most one recording. It drives [AudioCaptureService](./AudioCaptureService.md) for the tracks and [TranscriptionQueue](./TranscriptionQueue.md) for the pause and the job.

---

## Lifecycle

```
start(request)                         mic / mic_device, system / system_source, title, model, language,
                                       live_model
  → RecordingBusy if one is in progress; ValueError without a source
  → phase starting, job_id = a new id for the job it becomes:
    queue.recording_started(state) — a running queue pauses, its job stops
  → start_capture(mic_device, kind="mic"), then start_capture(system_source)
      a track that cannot start: the other is discarded, the queue let go, the error raised
  → phase live, started_at = the earliest track start (Unix time, s): queue.recording_updated(state)
  → with live_model: the light pass on the tracks (LiveTranscription); live = starting → on, or
    model_missing (not downloaded), or failed with the reason; the recording goes on in each
  → a watcher thread checks every 0.5 s that each capture process still runs

set_source(kind, on, device)           NotRecording unless live
  → mute (on false): capture.end_segment(job) — the capture stops, its segment is kept
  → unmute (on true): start_capture(device, kind) — a source not recorded from the start too
  → another device (None: the default) while on: end_segment, then start_capture with it;
    while muted it is only remembered
  → a capture that cannot start: the source stays off, the recording goes on, the error raised
  → SourceUnavailable: system audio turned on where this computer has none
  → queue.recording_updated(state); changes of sources wait for each other and the end of
    the recording waits for a change under way
  → the light pass gets the files written now

stop()                                 NotRecording unless live
  → phase stopping: queue.recording_updated(state); answers at once
  → on its own thread: the light pass gets what the tracks hold and finishes it meanwhile
  → capture.finish_recording(live jobs, ended segments) → one file in
    recordings/, each track built from its segments, silence where a source was off
  → before it, only_silence of the system capture and of its ended segments: a macOS system
    track of zeros only, which a refused System Audio Recording permission gives too
  → the light pass's whole text, waited for up to 10 s from the stop, then it is let go
  → queue.add(file, title, model, language, job_id, live_text, started_at, ended_at) — the
    recording joins the end of the queue as the job job_id, keeping the text (JobStore.live_text)
    and when it was made: started_at of the state and the moment of the stop (or of the lost
    source), as local time with its UTC offset (local_time()); its transcript keeps them;
    with that silent system track, a recording_system_silent event {title}: a hint, not an error
  → queue.recording_stopped(*events): the queue may run again only now; the events and the
    snapshot that ends the recording go out, and only then is the state cleared

watcher: a capture process ended by itself (a microphone unplugged, a helper that failed)
  → the same stop, and a recording_source_lost event {source: "mic" | "system", title};
    a capture stopped by set_source is not lost

watcher, every 2 s: what the tracks added since the last look (SilenceWatch)
  → no track louder than −50 dBFS in any 100 ms for 5 minutes (a muted source counts as
    quiet; with every source muted nothing is heard): a call_ended event
    {reason: "silence"} — the call may have ended; the recording goes on
  → told once, again only after a track was loud and then quiet for 5 minutes more

failure while stopping or queuing
  → a recording_failed event {title, error}; the temp files and the live text are gone, the
    queue is let go

levels()                               how loud each source is now, for WS /ws/recording/levels
  → per capture running, a LevelMeter on its file: the peak (dBFS) of what it wrote since the
    last look, of its newest 100 ms; a look between two writes of a capture (parec writes about
    every 100 ms) gives the last level again, twice at most; None for a source that is off or
    wrote nothing; −120 for
    digital silence; None as a whole without a live recording. Read only while a window listens

shutdown()                             the backend goes down (app lifespan)
  → the captures, the ended segments and the light pass are discarded; a recording still
    running is not saved
```

The phase, title, start time, the future job's id, the light pass (`live`: `state`, `error`, or null) and each source (`mic`, `system`: `on`, `device`, `available`) are `recording` in the queue snapshot; the light pass's text goes out through the queue as `text_fragments` of the recording (`TranscriptionQueue.recording_text()`), and the events go out with the queue's over `WS /ws/queue`. The models a job needs are checked by the route before `start()`, so a recording that could not be queued does not start.

`SilenceWatch` (`app/services/track_silence.py`) reads the WAV files the capture processes are still writing (`AudioCaptureService.track_path()`): 16-bit and 32-bit float PCM, from the data chunk to the end of the file, as the header sizes are still 0. A check that fell behind reads only the last 30 s. What the main process does with the event: [Live Recording → Calls](../ui/electron/live-recording.md#calls-starting-and-ending).

`is_recording()` is true from the start until the recording is queued or failed and its events and closing snapshot are out, so whoever waits for it to turn false finds them already sent; a `start()` in that moment is refused with `RecordingBusy` rather than having its queue pause undone by the old recording. `POST /data/reset`, deleting a speaker and a GPU restart wait for it: the recording writes a new file into `recordings/` and becomes a job.

---

## Source files

| File | Description |
|---|---|
| `app/services/live_recording_service.py` | The service |
| `app/api/routers/audio_capture.py` | `POST /audio/recording/start`, `POST /audio/recording/stop`, `PATCH /audio/recording/sources/{kind}`, `WS /ws/recording/levels`, `GET /audio/capture/inputs` |
| `app/services/live_transcription.py`, `app/services/live_audio.py` | The light pass and the mix of the tracks it hears ([Live Transcription](./LiveTranscription.md)) |
| `app/api/required_models.py` | The model check shared with `POST /queue/jobs` |
| `app/services/track_silence.py` | Whether the tracks have been quiet (`SilenceWatch`), how loud each is now (`LevelMeter`) |
| `tests/test_live_recording.py` | The service on a fake capture (`tests/capture_fakes.py`) and a real queue |
| `tests/test_track_silence.py` | Silence and levels of growing WAV files |
| `tests/test_capture_segments.py` | Tracks built from segments, on real ffmpeg |
