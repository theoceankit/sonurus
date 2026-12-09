"""The live recording, owned by the backend from start to the queue.

A recording takes the microphone, system audio or both, one capture process
per track (AudioCaptureService). Nothing of it lives in a window: a window
starts and stops it and shows it from the queue snapshot, so the window can be
closed and opened again while it runs.

    start   → the queue pauses (TranscriptionQueue.recording_started), each
              track starts; one that cannot start lets go of everything
    live    → a source may be muted, turned on or switched to another
              device (set_source): its capture stops, keeping what it
              recorded as a segment of its track, and a new one starts.
              A watcher checks the capture processes; one that ended by
              itself lost its source: the recording stops as if by Stop.
              It also reads the tracks: when none was loud for
              silence_after seconds, a call_ended event (reason silence)
              says the call may have ended, once until a track is loud
              again; the recording goes on
    stop    → answers at once; on its own thread the tracks stop together and
              become one file in recordings/, each built from its segments, the file is queued with the
              title, model and language it was started with, and the queue
              is let go last (recording_stopped), so the recording goes to
              the end of the queue

Phases in the snapshot: starting → live → stopping → none. Each source in it
(mic, system) says whether it records now, its device (null: the default) and
whether this computer can record it at all. A failure after
the start is a recording_failed event, a lost source a recording_source_lost
event; a saved recording whose system track held zeros only where that may be
a refused permission (macOS) a recording_system_silent event. They go out over
WS /ws/queue with the snapshot that ends the recording.
"""
import threading
import time
import uuid
from dataclasses import dataclass
from datetime import datetime

from app.logger import get_logger
from app.services.track_silence import LevelMeter, SilenceWatch

log = get_logger("LiveRecording")


class RecordingBusy(Exception):
    """A recording is already in progress."""


class NotRecording(Exception):
    """No live recording to stop or change."""


class SourceUnavailable(Exception):
    """A source this computer cannot record."""


NO_SYSTEM_AUDIO = "No system audio can be recorded on this computer."
KINDS = ("mic", "system")
# set_source(device=…) not given: the device stays as it is.
UNCHANGED = object()


@dataclass
class RecordingRequest:
    mic: bool
    # None: the default microphone / system audio source.
    mic_device: str | None
    system: bool
    system_source: str | None
    title: str
    whisper_model: str
    language: str | None
    diarize: bool = True
    # The Whisper model of the light pass while it records (None: none).
    live_model: str | None = None


class LiveModelMissing(Exception):
    """The model of the light pass is not downloaded: the recording goes on
    without live text."""


# A recording with no sound on any track this long may be a call that ended.
SILENCE_AFTER_SEC = 300.0
SILENCE_CHECK_SEC = 2.0
# How long the end of a recording waits for its light pass to finish the text.
LIVE_FLUSH_SEC = 10.0


def local_time(t: float) -> str:
    """A moment as local time with its UTC offset, as recordings keep it:
    its first ten characters are the local day, and the offset lets it be
    set against a calendar's events."""
    return datetime.fromtimestamp(t).astimezone().isoformat()


class LiveRecordingService:
    def __init__(self, capture, queue, poll_interval: float = 0.5,
                 silence_after: float = SILENCE_AFTER_SEC, silence_check: float = SILENCE_CHECK_SEC,
                 live_factory=None):
        """live_factory(model, language, on_text, on_state) makes the light pass
        of a recording started with a live model (LiveTranscription), or
        raises LiveModelMissing; None: recordings get no live text."""
        self._capture = capture
        self._live_factory = live_factory
        self._live = None
        self._queue = queue
        self._poll = poll_interval
        self._silence_after = silence_after
        self._silence_check = silence_check
        self._lock = threading.Lock()
        # Held by a change of a source and by the end of the recording, so the
        # end takes the tracks as a change leaves them.
        self._change = threading.Lock()
        self._state: dict | None = None
        self._request: RecordingRequest | None = None
        # kind ("mic" / "system") → its capture running now
        self._jobs: dict[str, str] = {}
        # What captures stopped mid-recording recorded, for the end.
        self._ended: list = []
        # Kinds whose capture is being stopped or started on purpose.
        self._changing: set[str] = set()
        # Level of each capture now, by its file.
        self._meters: dict[str, LevelMeter] = {}
        self._wake = threading.Event()

    def is_recording(self) -> bool:
        """From the start until the recording is queued (or failed) and its
        events and closing snapshot are out."""
        with self._lock:
            return self._state is not None

    def state(self) -> dict | None:
        with self._lock:
            return dict(self._state) if self._state else None

    def start(self, request: RecordingRequest) -> dict:
        """Start recording; returns the live state. Raises RecordingBusy,
        ValueError (no source) or RuntimeError (a track could not start, with
        a reason for the user)."""
        if not (request.mic or request.system):
            raise ValueError("Turn on the microphone or system audio to record.")
        # System audio not asked for may still be turned on later, if there is any.
        system_available = request.system or bool(self._capture.get_sources())
        with self._lock:
            if self._state is not None:
                raise RecordingBusy()
            self._state = {
                "phase": "starting", "title": request.title, "started_at": None,
                # The id of the job the recording becomes, so a window can follow it there.
                "job_id": str(uuid.uuid4()),
                "live": {"state": "starting", "error": None} if self._wants_live(request) else None,
                "mic": {"on": request.mic, "device": request.mic_device, "available": True},
                "system": {"on": request.system and system_available,
                           "device": request.system_source if system_available else None,
                           "available": system_available},
            }
            self._request = request
            self._jobs, self._ended = {}, []
            starting = dict(self._state)
        self._queue.recording_started(starting)
        try:
            if request.mic:
                self._jobs["mic"] = self._capture.start_capture(request.mic_device, kind="mic")
            if request.system:
                self._jobs["system"] = self._capture.start_capture(request.system_source)
        except Exception:
            for job_id in self._jobs.values():
                self._capture.discard(job_id)
            self._let_go()
            raise
        with self._lock:
            # The time counts from the first track: nothing is recorded before it.
            started_at = min(self._capture.started_at(j) for j in self._jobs.values())
            self._state = {**self._state, "phase": "live", "started_at": started_at}
            live = dict(self._state)
            jobs = dict(self._jobs)
        self._queue.recording_updated(live)
        if self._wants_live(request):
            self._start_live(request, started_at, jobs)
            live = self.state() or live
        self._wake.clear()
        threading.Thread(target=self._watch, name="recording-watch", daemon=True).start()
        return live

    def set_source(self, kind: str, on: bool | None = None, device=UNCHANGED) -> dict:
        """Mute or unmute a source of the live recording, or give it another
        device (None: the default); returns the live state. Muting stops its
        capture and keeps what it recorded; a new device ends one capture and
        starts the next; a muted source only remembers the device.

        Raises NotRecording, SourceUnavailable, or the start error of a capture
        that could not start: then the source is off and the recording goes on."""
        if kind not in KINDS:
            raise ValueError(f"Unknown source: {kind}")
        with self._change:
            with self._lock:
                if self._state is None or self._state["phase"] != "live":
                    raise NotRecording()
                source = dict(self._state[kind])
                if on and not source["available"]:
                    raise SourceUnavailable(NO_SYSTEM_AUDIO)
                job = self._jobs.get(kind)
                self._changing.add(kind)
            new_device = source["device"] if device is UNCHANGED else device
            want_on = source["on"] if on is None else on
            error = None
            try:
                if job and (not want_on or new_device != source["device"]):
                    segment = self._capture.end_segment(job)
                    with self._lock:
                        self._jobs.pop(kind, None)
                        self._ended.append(segment)
                    job = None
                if want_on and job is None:
                    try:
                        started = self._capture.start_capture(new_device, kind=kind)
                    except Exception as exc:
                        log.warning(f"The {kind} capture could not start: {exc}")
                        error, want_on = exc, False
                    else:
                        with self._lock:
                            self._jobs[kind] = started
            finally:
                with self._lock:
                    self._changing.discard(kind)
                    self._state = {**self._state, kind: {**source, "on": want_on, "device": new_device}}
                    state = dict(self._state)
                    jobs = dict(self._jobs)
                if self._live is not None:
                    self._live.set_tracks(self._live_tracks(jobs))
            self._queue.recording_updated(state)
        if error is not None:
            raise error
        return state

    def stop(self) -> dict:
        """Stop the live recording; answers at once, the file is made and
        queued on a thread of its own. Raises NotRecording."""
        stopping = self._begin_stop()
        if stopping is None:
            raise NotRecording()
        threading.Thread(target=self._finish, name="recording-stop", daemon=True).start()
        return stopping

    def levels(self) -> dict | None:
        """How loud each source is now, in dBFS: None for a source that is off
        or wrote nothing since the last look. None without a live recording."""
        with self._lock:
            if self._state is None or self._state["phase"] != "live":
                self._meters = {}
                return None
            jobs = {k: j for k, j in self._jobs.items() if k not in self._changing}
        levels = {}
        for kind in KINDS:
            try:
                path = self._capture.track_path(jobs[kind]) if kind in jobs else None
            except KeyError:
                path = None  # stopped since: muted
            if path is None:
                levels[kind] = None
                continue
            meter = self._meters.get(path) or self._meters.setdefault(path, LevelMeter(path))
            levels[kind] = meter.level()
        return levels

    def shutdown(self) -> None:
        """The backend goes down: the captures are let go, nothing is saved."""
        self._wake.set()
        with self._lock:
            jobs, ended = list(self._jobs.values()), list(self._ended)
            self._state, self._request, self._jobs, self._ended = None, None, {}, []
            live, self._live = self._live, None
        if live is not None:
            live.discard()
        for job_id in jobs:
            self._capture.discard(job_id)
        for segment in ended:
            self._capture.discard_segment(segment)

    # ── Internals ───────────────────────────────────────────────────────────

    def _begin_stop(self) -> dict | None:
        """live → stopping, once; None if there is no live recording."""
        with self._lock:
            if self._state is None or self._state["phase"] != "live":
                return None
            self._state = {**self._state, "phase": "stopping"}
            stopping = dict(self._state)
        self._wake.set()
        self._queue.recording_updated(stopping)
        return stopping

    def _watch(self) -> None:
        silence = SilenceWatch([], after=self._silence_after)
        told = False
        next_check = time.monotonic() + self._silence_check
        while not self._wake.wait(self._poll):
            with self._lock:
                jobs = {k: j for k, j in self._jobs.items() if k not in self._changing}
            lost = next((kind for kind, job_id in jobs.items() if not self._capture.alive(job_id)), None)
            if lost is not None:
                with self._lock:
                    # A capture stopped on purpose meanwhile is not a lost source.
                    gone = self._jobs.get(lost) == jobs[lost] and lost not in self._changing
                if not gone:
                    continue
                if self._begin_stop() is not None:
                    log.warning(f"The {lost} capture ended by itself; stopping the recording")
                    self._finish(lost=lost)
                return
            if time.monotonic() >= next_check:
                next_check = time.monotonic() + self._silence_check
                silence.set_paths(self._track_paths(jobs))
                silent = silence.check()
                if silent and not told:
                    self._queue.notify({"type": "call_ended", "reason": "silence"})
                told = silent

    def _track_paths(self, jobs: dict[str, str]) -> list[str]:
        paths = []
        for job_id in jobs.values():
            try:
                paths.append(self._capture.track_path(job_id))
            except KeyError:
                pass  # stopped since: muted
        return paths

    def _finish(self, lost: str | None = None) -> None:
        # The recording ends now: Stop was pressed or a source was lost. The
        # tracks still flush and become one file after it.
        stopped = time.time()
        # A change of a source under way ends first.
        with self._change, self._lock:
            request, jobs, ended = self._request, dict(self._jobs), list(self._ended)
            job_id, live, started = self._state["job_id"], self._live, self._state["started_at"]
        events = []
        try:
            # Read before the stop, which removes the tracks.
            silent = self._system_only_silence(jobs, ended)
            deadline = time.monotonic() + LIVE_FLUSH_SEC
            if live is not None:
                # What the tracks hold goes to the light pass, which finishes
                # it while the tracks become one file.
                live.finish()
            path = self._capture.finish_recording(jobs, ended)
            live_text = None
            if live is not None:
                live_text = live.result(timeout=max(0.0, deadline - time.monotonic()))
            self._queue.add(audio_path=path, title=request.title,
                            whisper_model=request.whisper_model, language=request.language,
                            diarize=request.diarize, job_id=job_id, live_text=live_text,
                            started_at=None if started is None else local_time(started), ended_at=local_time(stopped))
            if lost:
                events.append({"type": "recording_source_lost", "source": lost, "title": request.title})
            if silent:
                events.append({"type": "recording_system_silent", "title": request.title})
        except Exception as exc:
            log.exception("The recording could not be saved")
            events.append({"type": "recording_failed", "title": request.title, "error": str(exc)})
        finally:
            # Last: the recording is queued before the queue may run again.
            self._let_go(*events)

    def _wants_live(self, request: RecordingRequest) -> bool:
        return bool(request.live_model) and self._live_factory is not None

    def _start_live(self, request: RecordingRequest, origin: float, jobs: dict[str, str]) -> None:
        """The light pass of the recording, if its model is there; a failure
        to start it is said in the state and the recording goes on."""
        try:
            live = self._live_factory(request.live_model, request.language,
                                      self._queue.recording_text, self._live_state)
        except LiveModelMissing:
            self._live_state({"state": "model_missing", "error": None})
            return
        except Exception as exc:
            log.warning(f"Live transcription could not start: {exc}")
            self._live_state({"state": "failed", "error": f"Live transcription could not start: {exc}"})
            return
        with self._lock:
            if self._state is None or self._state["phase"] != "live":
                live = None  # stopped meanwhile
            else:
                self._live = live
        if live is not None:
            live.start(origin=origin, tracks=self._live_tracks(jobs))

    def _live_state(self, live: dict) -> None:
        with self._lock:
            if self._state is None or self._state.get("live") is None:
                return
            self._state = {**self._state, "live": dict(live)}
            state = dict(self._state)
        self._queue.recording_updated(state)

    def _live_tracks(self, jobs: dict[str, str]) -> dict[str, float]:
        """The files written now, each with when its capture started."""
        tracks = {}
        for job_id in jobs.values():
            try:
                tracks[self._capture.track_path(job_id)] = self._capture.started_at(job_id)
            except KeyError:
                pass  # stopped since: muted
        return tracks

    def _system_only_silence(self, jobs: dict[str, str], ended: list) -> bool:
        """Whether system audio was recorded and held zeros only, all of it."""
        checks = [self._capture.segment_only_silence(s) for s in ended if s.kind == "system"]
        if "system" in jobs:
            checks.append(self._capture.only_silence(jobs["system"]))
        return bool(checks) and all(checks)

    def _let_go(self, *events: dict) -> None:
        """The queue is let go and the events go out with the closing snapshot
        before the recording is over: whoever waits for is_recording() to turn
        False finds them out, and a new start cannot slip in before the old
        recording has let go of the queue."""
        with self._lock:
            live, self._live = self._live, None
        if live is not None:
            live.discard()
        try:
            self._queue.recording_stopped(*events)
        finally:
            with self._lock:
                self._state, self._request, self._jobs, self._ended = None, None, {}, []
