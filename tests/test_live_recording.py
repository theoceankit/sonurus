"""LiveRecordingService: the backend owns a live recording from start to queue.

The capture side is a fake (no processes, no ffmpeg); the queue is real, on a
temporary database, with its worker not running.
"""
import threading
import time
from datetime import datetime
from pathlib import Path

import pytest

from app.services.job_store import JobStore
from app.services.live_recording_service import (
    LiveRecordingService, NotRecording, RecordingBusy, RecordingRequest, SourceUnavailable,
)
from app.services.transcription_queue import TranscriptionQueue
from capture_fakes import FakeCapture


@pytest.fixture
def queue(tmp_path):
    q = TranscriptionQueue(JobStore(db_path=str(tmp_path / "jobs.db")), run_job=lambda *a: 1,
                           recordings_dir=tmp_path)
    events = []
    q.subscribe(events.append)
    q.events = events
    return q


@pytest.fixture
def capture(tmp_path):
    return FakeCapture(tmp_path)


@pytest.fixture
def service(capture, queue):
    svc = LiveRecordingService(capture, queue, poll_interval=0.01)
    yield svc
    svc.shutdown()


def _request(mic=True, system=True, **kw):
    fields = dict(mic=mic, mic_device=None, system=system, system_source=None,
                  title="Standup", whisper_model="small", language="en")
    fields.update(kw)
    return RecordingRequest(**fields)


def _wait_idle(service, timeout=5):
    deadline = time.time() + timeout
    while service.is_recording() and time.time() < deadline:
        time.sleep(0.01)
    assert not service.is_recording(), "the recording did not finish"


def _types(queue):
    return [e["type"] for e in queue.events if e["type"] != "snapshot"]


# ── Starting ─────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("mic, system, kinds", [
    (True, True, {"mic", "system"}), (True, False, {"mic"}), (False, True, {"system"}),
])
def test_start_captures_the_chosen_sources_and_is_live_in_the_queue_snapshot(
        service, capture, queue, mic, system, kinds):
    state = service.start(_request(mic=mic, system=system, mic_device="alsa_input.x", system_source="x.monitor"))
    assert {j["kind"] for j in capture.jobs.values()} == kinds
    for job in capture.jobs.values():
        assert job["source"] == ("alsa_input.x" if job["kind"] == "mic" else "x.monitor")
    assert state["phase"] == "live"
    snapshot = queue.snapshot()
    assert snapshot["recording"] == state
    assert snapshot["recording"]["title"] == "Standup"
    assert snapshot["recording"]["mic"] == {"on": mic, "device": "alsa_input.x", "available": True}
    assert snapshot["recording"]["system"] == {"on": system, "device": "x.monitor", "available": True}
    assert service.is_recording()


def test_the_recording_counts_from_its_first_track(service, capture):
    state = service.start(_request())
    assert state["started_at"] == min(j["started_at"] for j in capture.jobs.values())


def test_start_pauses_the_running_queue_for_the_recording(service, queue):
    service.start(_request())
    snapshot = queue.snapshot()
    assert (snapshot["paused"], snapshot["paused_by_recording"]) == (True, True)


def test_start_shows_starting_before_live(service, queue):
    service.start(_request())
    phases = [e["recording"]["phase"] for e in queue.events
              if e["type"] == "snapshot" and e["recording"]]
    assert phases[0] == "starting"
    assert phases[-1] == "live"


def test_start_without_a_source_is_refused(service, queue):
    with pytest.raises(ValueError):
        service.start(_request(mic=False, system=False))
    assert queue.snapshot()["recording"] is None


def test_a_second_start_is_refused_while_recording(service):
    service.start(_request())
    with pytest.raises(RecordingBusy):
        service.start(_request())


@pytest.mark.parametrize("failing", ["mic", "system"])
def test_a_source_that_cannot_start_lets_go_of_the_other_and_of_the_queue(service, capture, queue, failing):
    capture.fail_start[failing] = RuntimeError(f"{failing} is busy")
    with pytest.raises(RuntimeError, match=f"{failing} is busy"):
        service.start(_request())
    assert capture.jobs == {}
    snapshot = queue.snapshot()
    assert snapshot["recording"] is None
    assert (snapshot["paused"], snapshot["paused_by_recording"]) == (False, False)
    assert not service.is_recording()


# ── Stopping ─────────────────────────────────────────────────────────────────

def test_stop_answers_at_once_and_queues_the_recording_with_its_settings(service, capture, queue):
    service.start(_request(title="Weekly", whisper_model="medium", language="de"))
    jobs = dict(capture.jobs)
    state = service.stop()
    assert state["phase"] == "stopping"
    _wait_idle(service)
    system = next(j for j, v in jobs.items() if v["kind"] == "system")
    mic = next(j for j, v in jobs.items() if v["kind"] == "mic")
    assert capture.stopped == [(system, mic)]
    [job] = queue.snapshot()["jobs"]
    assert (job["title"], job["whisper_model"], job["language"]) == ("Weekly", "medium", "de")
    assert job["diarize"] is True
    assert job["audio_path"].endswith(f"sonorus-rec-{system}.wav")
    snapshot = queue.snapshot()
    assert snapshot["recording"] is None
    assert snapshot["paused_by_recording"] is False


def test_the_queue_resumes_only_after_the_recording_is_queued(service, queue):
    service.start(_request())
    service.stop()
    _wait_idle(service)
    after_job = [e for e in queue.events if e["type"] == "snapshot" and e["jobs"]]
    assert after_job[0]["recording"] is not None, "the job was queued after the queue was let go"
    assert queue.snapshot()["paused"] is False


def test_stop_without_a_live_recording_is_refused(service):
    with pytest.raises(NotRecording):
        service.stop()
    service.start(_request())
    service.stop()
    with pytest.raises(NotRecording):
        service.stop()


def test_a_failed_stop_tells_why_and_lets_go(service, capture, queue):
    capture.fail_stop = RuntimeError("No audio was captured from the microphone.")
    service.start(_request(mic=True, system=False))
    service.stop()
    _wait_idle(service)
    [failed] = [e for e in queue.events if e["type"] == "recording_failed"]
    assert failed["error"] == "No audio was captured from the microphone."
    assert failed["title"] == "Standup"
    assert queue.snapshot()["jobs"] == []
    assert queue.snapshot()["recording"] is None


@pytest.mark.parametrize("how", ["failed", "lost"])
def test_the_events_are_out_before_the_recording_is_over(service, capture, queue, monkeypatch, how):
    # A slow publish must not leave a gap where is_recording() is already
    # False but the event and the closing snapshot are not out yet.
    stopped = queue.recording_stopped

    def _slow(*events):
        time.sleep(0.2)
        stopped(*events)

    monkeypatch.setattr(queue, "recording_stopped", _slow)
    service.start(_request(system=False))
    if how == "failed":
        capture.fail_stop = RuntimeError("boom")
        service.stop()
    else:
        capture.lose("mic")
    _wait_idle(service)
    expected = "recording_failed" if how == "failed" else "recording_source_lost"
    assert expected in _types(queue)
    assert queue.events[-1]["type"] == "snapshot"
    assert queue.events[-1]["recording"] is None


def test_a_start_right_after_a_stop_is_not_let_go_by_the_old_recording(service, capture, queue, monkeypatch):
    stopped = queue.recording_stopped
    restarted = []

    def _start_in_between(*events):
        # The old recording is not over yet: a new one must wait for it.
        try:
            service.start(_request())
            restarted.append(True)
        except RecordingBusy:
            restarted.append(False)
        stopped(*events)

    monkeypatch.setattr(queue, "recording_stopped", _start_in_between)
    service.start(_request())
    service.stop()
    _wait_idle(service)
    assert restarted == [False]
    assert queue.snapshot()["recording"] is None


def test_a_recording_that_cannot_be_queued_tells_why(service, queue, monkeypatch):
    monkeypatch.setattr(queue, "add", lambda **kw: (_ for _ in ()).throw(OSError("disk full")))
    service.start(_request())
    service.stop()
    _wait_idle(service)
    assert "recording_failed" in _types(queue)
    assert queue.snapshot()["recording"] is None


def _local(t: float) -> str:
    return datetime.fromtimestamp(t).astimezone().isoformat()


def test_the_queued_recording_keeps_when_it_started_and_when_it_was_stopped(service, capture, queue):
    service.start(_request())
    started = min(j["started_at"] for j in capture.jobs.values())
    before = time.time()
    service.stop()
    _wait_idle(service)
    after = time.time()
    [job] = queue.snapshot()["jobs"]
    assert job["started_at"] == _local(started)
    ended = datetime.fromisoformat(job["ended_at"])
    assert ended.utcoffset() is not None, "the time keeps its zone, for a calendar to compare"
    assert before - 1 <= ended.timestamp() <= after + 1


# ── A source lost mid-recording ──────────────────────────────────────────────

@pytest.mark.parametrize("lost", ["mic", "system"])
def test_a_lost_source_stops_saves_and_queues_the_recording(service, capture, queue, lost):
    service.start(_request())
    started = min(j["started_at"] for j in capture.jobs.values())
    capture.lose(lost)
    _wait_idle(service)
    assert len(capture.stopped) == 1
    assert len(queue.snapshot()["jobs"]) == 1
    [event] = [e for e in queue.events if e["type"] == "recording_source_lost"]
    assert event == {"type": "recording_source_lost", "source": lost, "title": "Standup"}
    [job] = queue.snapshot()["jobs"]
    assert job["started_at"] == _local(started)
    assert job["ended_at"] is not None


def test_nothing_is_reported_lost_after_a_stop(service, capture, queue):
    service.start(_request())
    service.stop()
    _wait_idle(service)
    capture.lose("mic")
    time.sleep(0.05)
    assert "recording_source_lost" not in _types(queue)


# ── The backend going down ───────────────────────────────────────────────────

def test_shutdown_lets_go_of_the_captures(service, capture, queue):
    service.start(_request())
    service.shutdown()
    assert capture.jobs == {}
    assert len(capture.discarded) == 2
    assert not service.is_recording()


def test_a_start_and_a_stop_from_two_threads_do_not_both_run(service, capture):
    service.start(_request())
    errors = []

    def _stop():
        try:
            service.stop()
        except NotRecording as exc:
            errors.append(exc)

    threads = [threading.Thread(target=_stop) for _ in range(4)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    _wait_idle(service)
    assert len(errors) == 3
    assert len(capture.stopped) == 1


def test_snapshots_and_events_match_the_models_the_ui_types_come_from(service, capture, queue):
    from app.api.schemas import QueueSnapshot, RecordingFailedEvent, RecordingSourceLostEvent
    service.start(_request())
    capture.lose("mic")
    _wait_idle(service)
    capture.fail_stop = RuntimeError("boom")
    service.start(_request())
    service.stop()
    _wait_idle(service)
    models = {"snapshot": QueueSnapshot, "recording_failed": RecordingFailedEvent,
              "recording_source_lost": RecordingSourceLostEvent}
    assert {"recording_failed", "recording_source_lost"} <= set(_types(queue))
    for event in queue.events:
        assert models[event["type"]].model_validate(event).model_dump() == event


# ── Silence ──────────────────────────────────────────────────────────────────

def _silent_wav(path, seconds=1):
    import struct
    rate = 48000
    fmt = struct.pack("<HHIIHH", 1, 1, rate, rate * 2, 2, 16)
    data = bytes(int(seconds * rate) * 2)
    with open(path, "wb") as f:
        f.write(b"RIFF" + struct.pack("<I", 0) + b"WAVE" + b"fmt " + struct.pack("<I", 16) + fmt
                + b"data" + struct.pack("<I", 0) + data)


def _wait_for(predicate, timeout=5):
    deadline = time.time() + timeout
    while not predicate() and time.time() < deadline:
        time.sleep(0.01)
    return predicate()


def test_quiet_tracks_for_the_while_say_the_call_may_have_ended(capture, queue):
    service = LiveRecordingService(capture, queue, poll_interval=0.01, silence_after=0.2, silence_check=0.01)
    try:
        service.start(_request())
        for job_id in capture.jobs:
            _silent_wav(capture.track_path(job_id))
        assert _wait_for(lambda: "call_ended" in _types(queue))
        ended = [e for e in queue.events if e["type"] == "call_ended"]
        assert ended == [{"type": "call_ended", "reason": "silence"}]
        assert service.is_recording()
    finally:
        service.shutdown()


def test_the_silence_is_told_once_while_it_lasts(capture, queue):
    service = LiveRecordingService(capture, queue, poll_interval=0.01, silence_after=0.1, silence_check=0.01)
    try:
        service.start(_request(system=False))
        for job_id in capture.jobs:
            _silent_wav(capture.track_path(job_id))
        assert _wait_for(lambda: "call_ended" in _types(queue))
        time.sleep(0.4)
        assert _types(queue).count("call_ended") == 1
    finally:
        service.shutdown()


def test_the_call_ended_event_matches_its_model(capture, queue):
    from app.api.schemas import CallEndedEvent
    service = LiveRecordingService(capture, queue, poll_interval=0.01, silence_after=0.1, silence_check=0.01)
    try:
        service.start(_request(system=False))
        for job_id in capture.jobs:
            _silent_wav(capture.track_path(job_id))
        assert _wait_for(lambda: "call_ended" in _types(queue))
        event = next(e for e in queue.events if e["type"] == "call_ended")
        assert CallEndedEvent.model_validate(event).model_dump() == event
    finally:
        service.shutdown()


# ── System audio that held nothing ───────────────────────────────────────────
#
# macOS gives a system track of zeros when Sonorus may not record system audio.
# The recording is saved and queued all the same; an event says where to allow
# it, as nothing playing looks the same.

def test_a_system_track_of_zeros_only_is_saved_and_told(service, capture, queue):
    capture.only_zeros = {"system"}
    service.start(_request())
    service.stop()
    _wait_idle(service)
    assert len(queue.snapshot()["jobs"]) == 1
    assert [e for e in queue.events if e["type"] == "recording_system_silent"] == [
        {"type": "recording_system_silent", "title": "Standup"}]
    assert "recording_failed" not in _types(queue)


def test_a_system_track_with_sound_tells_nothing(service, capture, queue):
    service.start(_request())
    service.stop()
    _wait_idle(service)
    assert "recording_system_silent" not in _types(queue)


def test_a_silent_microphone_is_not_a_system_audio_hint(service, capture, queue):
    capture.only_zeros = {"mic"}
    service.start(_request(system=False))
    service.stop()
    _wait_idle(service)
    assert "recording_system_silent" not in _types(queue)


def test_a_recording_that_failed_gives_no_silence_hint(service, capture, queue):
    capture.only_zeros = {"system"}
    capture.fail_stop = RuntimeError("boom")
    service.start(_request())
    service.stop()
    _wait_idle(service)
    assert _types(queue) == ["recording_failed"]


def test_the_system_silent_event_matches_its_model(service, capture, queue):
    from app.api.schemas import RecordingSystemSilentEvent
    capture.only_zeros = {"system"}
    service.start(_request())
    service.stop()
    _wait_idle(service)
    event = next(e for e in queue.events if e["type"] == "recording_system_silent")
    assert RecordingSystemSilentEvent.model_validate(event).model_dump() == event


def test_a_recording_without_diarization_is_queued_without_it(service, queue):
    service.start(_request(title="Plain", diarize=False))
    service.stop()
    _wait_idle(service)
    [job] = queue.snapshot()["jobs"]
    assert job["diarize"] is False


# ── Sources muted, turned on and switched mid-recording ──────────────────────
#
# Muting stops the capture of a source: what it recorded so far is kept as a
# segment of its track, and nothing more is captured until it is on again.
# Turning it on starts a new capture; a new device ends one segment and starts
# the next. When the recording stops, the tracks are built from their segments.

def _kinds(capture):
    return sorted(j["kind"] for j in capture.jobs.values())


def test_muting_a_source_ends_its_capture_and_keeps_what_it_recorded(service, capture, queue):
    service.start(_request())
    mic_job = next(j for j, v in capture.jobs.items() if v["kind"] == "mic")
    state = service.set_source("mic", on=False)
    assert state["mic"]["on"] is False
    assert _kinds(capture) == ["system"]
    assert [s.job for s in capture.ended] == [mic_job]
    assert mic_job not in capture.discarded
    assert queue.snapshot()["recording"]["mic"]["on"] is False


def test_unmuting_starts_the_same_device_again(service, capture):
    service.start(_request(mic_device="alsa_input.maono"))
    service.set_source("mic", on=False)
    state = service.set_source("mic", on=True)
    assert state["mic"] == {"on": True, "device": "alsa_input.maono", "available": True}
    [mic] = [v for v in capture.jobs.values() if v["kind"] == "mic"]
    assert mic["source"] == "alsa_input.maono"


def test_a_source_not_recorded_from_the_start_can_be_turned_on(service, capture):
    service.start(_request(system=False, system_source="x.monitor"))
    assert _kinds(capture) == ["mic"]
    state = service.set_source("system", on=True)
    assert state["system"]["on"] is True
    assert _kinds(capture) == ["mic", "system"]
    assert next(v for v in capture.jobs.values() if v["kind"] == "system")["source"] == "x.monitor"


def test_a_new_device_ends_one_segment_and_starts_the_next(service, capture):
    service.start(_request(mic_device=None))
    old = next(j for j, v in capture.jobs.items() if v["kind"] == "mic")
    state = service.set_source("mic", device="alsa_input.maono")
    assert state["mic"] == {"on": True, "device": "alsa_input.maono", "available": True}
    assert [s.job for s in capture.ended] == [old]
    [mic] = [v for v in capture.jobs.values() if v["kind"] == "mic"]
    assert mic["source"] == "alsa_input.maono"


def test_a_new_device_for_a_muted_source_is_only_remembered(service, capture):
    service.start(_request())
    service.set_source("mic", on=False)
    state = service.set_source("mic", device="alsa_input.maono")
    assert state["mic"] == {"on": False, "device": "alsa_input.maono", "available": True}
    assert _kinds(capture) == ["system"]
    service.set_source("mic", on=True)
    assert next(v for v in capture.jobs.values() if v["kind"] == "mic")["source"] == "alsa_input.maono"


def test_the_default_device_is_null(service, capture):
    service.start(_request(mic_device="alsa_input.maono"))
    state = service.set_source("mic", device=None)
    assert state["mic"]["device"] is None
    assert next(v for v in capture.jobs.values() if v["kind"] == "mic")["source"] is None


def test_both_sources_may_be_muted_and_the_recording_goes_on(service, capture, queue):
    service.start(_request())
    service.set_source("mic", on=False)
    service.set_source("system", on=False)
    assert capture.jobs == {}
    assert service.state()["phase"] == "live"
    time.sleep(0.05)
    assert "recording_source_lost" not in _types(queue)


def test_a_source_that_cannot_start_again_stays_off_and_the_recording_goes_on(service, capture, queue):
    service.start(_request())
    service.set_source("mic", on=False)
    capture.fail_start["mic"] = RuntimeError("The selected microphone is not available: x.")
    with pytest.raises(RuntimeError, match="not available"):
        service.set_source("mic", on=True)
    state = service.state()
    assert (state["phase"], state["mic"]["on"]) == ("live", False)
    assert queue.snapshot()["recording"]["mic"]["on"] is False


def test_a_device_that_cannot_start_leaves_the_source_off_with_that_device(service, capture):
    service.start(_request())
    capture.fail_start["mic"] = RuntimeError("busy")
    with pytest.raises(RuntimeError):
        service.set_source("mic", device="alsa_input.maono")
    assert service.state()["mic"] == {"on": False, "device": "alsa_input.maono", "available": True}
    assert _kinds(capture) == ["system"]


def test_muting_is_not_a_lost_source(service, capture, queue):
    service.start(_request())
    service.set_source("mic", on=False)
    service.set_source("mic", device="alsa_input.maono")
    time.sleep(0.1)
    assert service.state()["phase"] == "live"
    assert "recording_source_lost" not in _types(queue)


def test_a_source_turned_on_later_is_watched_for_loss(service, capture, queue):
    service.start(_request(system=False))
    service.set_source("system", on=True)
    capture.lose("system")
    _wait_idle(service)
    [event] = [e for e in queue.events if e["type"] == "recording_source_lost"]
    assert event["source"] == "system"


def test_stop_builds_the_recording_from_every_segment(service, capture, queue):
    service.start(_request())
    service.set_source("mic", on=False)
    service.set_source("mic", on=True)
    live = {v["kind"]: j for j, v in capture.jobs.items()}
    service.stop()
    _wait_idle(service)
    [(given_live, given_ended)] = capture.finished
    assert given_live == live
    assert [s.kind for s in given_ended] == ["mic"]
    assert len(queue.snapshot()["jobs"]) == 1


def test_stop_with_every_source_muted_still_builds_from_the_segments(service, capture, queue):
    service.start(_request())
    service.set_source("mic", on=False)
    service.set_source("system", on=False)
    service.stop()
    _wait_idle(service)
    [(given_live, given_ended)] = capture.finished
    assert given_live == {}
    assert sorted(s.kind for s in given_ended) == ["mic", "system"]


def test_sources_cannot_change_without_a_live_recording(service, capture):
    with pytest.raises(NotRecording):
        service.set_source("mic", on=False)
    service.start(_request())
    service.stop()
    with pytest.raises(NotRecording):
        service.set_source("mic", on=False)


def test_system_audio_this_computer_cannot_record_is_unavailable(service, capture):
    capture.sources_available = False
    state = service.start(_request(system=False))
    assert state["system"] == {"on": False, "device": None, "available": False}
    with pytest.raises(SourceUnavailable):
        service.set_source("system", on=True)
    assert _kinds(capture) == ["mic"]


def test_shutdown_lets_go_of_the_segments_too(service, capture):
    service.start(_request())
    service.set_source("mic", on=False)
    [segment] = capture.ended
    service.shutdown()
    assert segment.job in capture.discarded
    assert capture.jobs == {}


def test_a_muted_system_track_of_zeros_is_still_told(service, capture, queue):
    capture.only_zeros = {"system"}
    service.start(_request())
    service.set_source("system", on=False)
    service.stop()
    _wait_idle(service)
    assert "recording_system_silent" in _types(queue)


def test_silence_counts_muted_sources_as_quiet(capture, queue):
    service = LiveRecordingService(capture, queue, poll_interval=0.01, silence_after=0.2, silence_check=0.01)
    try:
        service.start(_request())
        service.set_source("mic", on=False)
        service.set_source("system", on=False)
        assert _wait_for(lambda: "call_ended" in _types(queue))
    finally:
        service.shutdown()


def test_snapshots_with_changed_sources_match_the_models(service, capture, queue):
    from app.api.schemas import QueueSnapshot
    service.start(_request())
    service.set_source("mic", on=False)
    service.set_source("system", device="x.monitor")
    for event in queue.events:
        if event["type"] == "snapshot":
            assert QueueSnapshot.model_validate(event).model_dump() == event


# ── Levels of the sources ────────────────────────────────────────────────────

def _tone_wav(path, level_db, seconds=0.2):
    import struct
    import numpy as np
    rate = 48000
    fmt = struct.pack("<HHIIHH", 1, 1, rate, rate * 2, 2, 16)
    n = int(seconds * rate)
    tone = (32767 * 10 ** (level_db / 20) * np.sin(2 * np.pi * 440 * np.arange(n) / rate)).astype("<i2")
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    with open(path, "wb") as f:
        f.write(b"RIFF" + struct.pack("<I", 0) + b"WAVE" + b"fmt " + struct.pack("<I", 16) + fmt
                + b"data" + struct.pack("<I", 0) + tone.tobytes())


def test_levels_of_the_sources_recording_now(service, capture):
    assert service.levels() is None
    service.start(_request())
    jobs = {v["kind"]: j for j, v in capture.jobs.items()}
    _tone_wav(capture.track_path(jobs["mic"]), -20)
    levels = service.levels()
    assert levels["mic"] == pytest.approx(-20, abs=0.5)
    assert levels["system"] is None  # nothing written yet
    service.set_source("mic", on=False)
    assert service.levels()["mic"] is None


# ── Live text ────────────────────────────────────────────────────────────────

class FakeLive:
    """The light pass, in process: what it was given, and text on demand."""

    def __init__(self, model, language, on_text, on_state):
        self.model, self.language, self.on_text, self.on_state = model, language, on_text, on_state
        self.tracks, self.started, self.finished, self.discarded = [], None, False, False
        self.fragments = []

    def start(self, origin, tracks):
        self.started = origin
        self.tracks.append(dict(tracks))
        self.on_state({"state": "on", "error": None})

    def set_tracks(self, tracks):
        self.tracks.append(dict(tracks))

    def say(self, *texts):
        new = [{"start": float(i), "end": float(i + 1), "text": t} for i, t in enumerate(texts, len(self.fragments))]
        self.fragments.extend(new)
        self.on_text(new)

    def finish(self):
        self.finished = True

    def result(self, timeout):
        return list(self.fragments)

    def discard(self):
        self.discarded = True


@pytest.fixture
def lives():
    return []


@pytest.fixture
def live_service(capture, queue, lives):
    def factory(model, language, on_text, on_state):
        if model == "missing":
            from app.services.live_recording_service import LiveModelMissing
            raise LiveModelMissing(model)
        lives.append(FakeLive(model, language, on_text, on_state))
        return lives[-1]
    svc = LiveRecordingService(capture, queue, poll_interval=0.01, live_factory=factory)
    yield svc
    svc.shutdown()


def test_a_recording_without_a_live_model_has_no_live_text(live_service, lives, queue):
    state = live_service.start(_request())
    assert state["live"] is None and not lives
    assert queue.snapshot()["recording"]["live"] is None


def test_the_light_pass_starts_with_the_tracks_on_the_recordings_clock(live_service, capture, lives, queue):
    state = live_service.start(_request(live_model="base", language=None))
    live = lives[0]
    assert live.model == "base" and live.language is None
    assert live.started == state["started_at"]
    assert live.tracks[0] == {capture.track_path(j): capture.started_at(j) for j in capture.jobs}
    assert queue.snapshot()["recording"]["live"] == {"state": "on", "error": None}


def test_its_text_goes_out_as_the_recordings_text(live_service, lives, queue):
    live_service.start(_request(live_model="base"))
    lives[0].say("Hello.", "Good morning.")
    events = [e for e in queue.events if e["type"] == "text_fragments"]
    assert events[-1]["owner"] == {"recording": True} and events[-1]["at"] == 0
    assert [f["text"] for f in events[-1]["fragments"]] == ["Hello.", "Good morning."]
    whole = queue.recording_text_event()
    assert whole["reset"] and len(whole["fragments"]) == 2


def test_muting_a_source_gives_the_light_pass_the_tracks_left(live_service, capture, lives):
    live_service.start(_request(live_model="base"))
    live_service.set_source("system", on=False)
    mic = next(j for j, job in capture.jobs.items() if job["kind"] == "mic")
    assert lives[0].tracks[-1] == {capture.track_path(mic): capture.started_at(mic)}


def test_the_recordings_job_keeps_its_id_and_its_live_text(live_service, lives, queue):
    state = live_service.start(_request(live_model="base"))
    lives[0].say("Hello.")
    live_service.stop()
    _wait_idle(live_service)
    job = queue.snapshot()["jobs"][-1]
    assert job["id"] == state["job_id"] and job["has_live_text"]
    assert queue._store.live_text(job["id"]) == lives[0].fragments
    assert lives[0].finished and lives[0].discarded
    assert queue.recording_text_event() is None
    last_text = [e for e in queue.events if e["type"] == "text_fragments"][-1]
    assert last_text["owner"] == {"recording": True} and last_text["reset"] and last_text["fragments"] == []


def test_a_recording_without_live_text_still_becomes_its_own_job(service, queue):
    state = service.start(_request())
    service.stop()
    _wait_idle(service)
    job = queue.snapshot()["jobs"][-1]
    assert job["id"] == state["job_id"] and not job["has_live_text"]


def test_a_missing_model_is_said_and_the_recording_goes_on(live_service, queue):
    state = live_service.start(_request(live_model="missing"))
    assert state["phase"] == "live"
    assert queue.snapshot()["recording"]["live"] == {"state": "model_missing", "error": None}
    live_service.stop()
    _wait_idle(live_service)
    assert not queue.snapshot()["jobs"][-1]["has_live_text"]


def test_a_failing_light_pass_is_said_and_the_recording_goes_on(live_service, lives, queue):
    live_service.start(_request(live_model="base"))
    lives[0].on_state({"state": "failed", "error": "Live transcription stopped: not enough memory"})
    assert queue.snapshot()["recording"]["live"]["state"] == "failed"
    assert live_service.is_recording()


def test_a_recording_that_fails_to_save_takes_its_live_text_with_it(live_service, capture, lives, queue):
    capture.fail_stop = RuntimeError("disk full")
    live_service.start(_request(live_model="base"))
    lives[0].say("Hello.")
    live_service.stop()
    _wait_idle(live_service)
    assert queue.snapshot()["jobs"] == []
    assert lives[0].discarded


def test_shutdown_lets_go_of_the_light_pass(live_service, lives):
    live_service.start(_request(live_model="base"))
    live_service.shutdown()
    assert lives[0].discarded
