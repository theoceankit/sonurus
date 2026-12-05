"""The progress of the running job in the queue: the share done, time run and
time left in the snapshot, its text as text_fragments events, and the steps'
times kept for the next job."""
import threading

import pytest

from app.api.schemas import QueueSnapshot, TextFragmentsEvent
from app.services.job_progress import DEFAULT_WEIGHTS
from app.services.job_store import JobStore
from app.services.pipeline_process import PipelineCancelled
from app.services.transcription_queue import TranscriptionQueue
from queue_helpers import wait_for


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


class Steps:
    """A pipeline the test moves on by hand: run(job, on_progress, cancel)
    waits for each action the test queues and does it."""

    def __init__(self):
        self.actions = []
        self.cond = threading.Condition()
        self.started = threading.Event()
        self.result = 7

    def do(self, action):
        with self.cond:
            self.actions.append(action)
            self.cond.notify_all()

    def finish(self, result=7):
        self.do(("finish", result))

    def __call__(self, job, on_progress, cancel_event):
        self.started.set()
        while True:
            with self.cond:
                while not self.actions and not cancel_event.is_set():
                    self.cond.wait(0.01)
                if cancel_event.is_set():
                    raise PipelineCancelled()
                kind, value = self.actions.pop(0)
            if kind == "finish":
                return value
            if kind == "step":
                on_progress(value)
            else:
                getattr(on_progress, kind)(**value) if kind == "meta" else getattr(on_progress, kind)(value)
            if kind != "meta":
                self.done_count = getattr(self, "done_count", 0) + 1


@pytest.fixture
def env(tmp_path):
    recordings = tmp_path / "recordings"
    recordings.mkdir()
    store = JobStore(db_path=str(tmp_path / "db.sqlite"))
    steps, clock, events = Steps(), Clock(), []
    q = TranscriptionQueue(store, steps, recordings_dir=recordings, clock=clock)
    q.subscribe(events.append)
    q.pause()
    q.start_worker()
    path = recordings / "sonorus-import-a.wav"
    path.write_bytes(b"x")
    job = q.add(audio_path=str(path), title="Weekly sync", whisper_model="large-v3", language="en")
    yield q, store, steps, clock, events, job
    q.stop_worker()


def _settle(steps, n):
    wait_for(lambda: getattr(steps, "done_count", 0) >= n)


def _start(q, steps):
    q.start()
    assert steps.started.wait(5)


def test_a_waiting_job_has_no_progress(env):
    q, *_ = env
    assert q.snapshot()["progress"] is None


def test_the_snapshot_has_the_share_done_and_the_time_run(env):
    q, store, steps, clock, events, job = env
    _start(q, steps)
    steps.do(("step", "Loading models…"))
    clock.now += 30
    steps.do(("step", "Transcribing audio…"))
    steps.do(("share", 0.5))
    _settle(steps, 3)
    clock.now += 1
    progress = q.snapshot()["progress"]
    weights = DEFAULT_WEIGHTS
    assert progress["fraction"] == pytest.approx((weights["load"] + weights["transcribe"] / 2) / sum(weights.values()))
    assert progress["elapsed"] == pytest.approx(31)
    assert progress["remaining"] is not None
    QueueSnapshot(**q.snapshot())


def test_a_new_step_publishes_at_once_and_shares_not_more_than_twice_a_second(env):
    q, store, steps, clock, events, job = env
    _start(q, steps)
    steps.do(("step", "Transcribing audio…"))
    _settle(steps, 1)
    before = len(events)
    for share in (0.1, 0.2, 0.3):
        steps.do(("share", share))
    _settle(steps, 4)
    assert len(events) == before   # within half a second of the step
    clock.now += 0.6
    steps.do(("share", 0.4))
    _settle(steps, 5)
    wait_for(lambda: len(events) == before + 1)
    assert events[-1]["progress"]["fraction"] > 0


def test_text_goes_out_a_chunk_at_a_time_and_whole_to_a_window_that_connects(env):
    q, store, steps, clock, events, job = env
    _start(q, steps)
    steps.do(("step", "Transcribing audio…"))
    steps.do(("text", [{"start": 0.0, "end": 24.3, "text": "Hello."}]))
    steps.do(("text", [{"start": 25.8, "end": 54.9, "text": "Hi there."}]))
    _settle(steps, 3)
    texts = [e for e in events if e["type"] == "text_fragments"]
    assert [(e["at"], e["fragments"][0]["text"], e["reset"]) for e in texts] == [(0, "Hello.", False), (1, "Hi there.", False)]
    assert all(e["owner"] == {"job_id": job["id"]} for e in texts)
    whole = q.text_event()
    TextFragmentsEvent(**whole)
    assert whole["reset"] and whole["at"] == 0 and [f["text"] for f in whole["fragments"]] == ["Hello.", "Hi there."]
    # Text events carry no snapshot after them.
    assert events[-1]["type"] == "text_fragments"


def test_the_end_of_the_job_clears_its_text_and_progress(env):
    q, store, steps, clock, events, job = env
    _start(q, steps)
    steps.do(("text", [{"start": 0.0, "end": 1.0, "text": "Hello."}]))
    _settle(steps, 1)
    steps.finish()
    wait_for(lambda: q.snapshot()["running_job_id"] is None)
    assert q.snapshot()["progress"] is None and q.text_event() is None
    cleared = [e for e in events if e["type"] == "text_fragments" and e["reset"]]
    assert cleared and cleared[-1]["fragments"] == [] and cleared[-1]["owner"] == {"job_id": job["id"]}


def test_a_paused_job_starts_over(env):
    q, store, steps, clock, events, job = env
    _start(q, steps)
    steps.do(("step", "Transcribing audio…"))
    steps.do(("text", [{"start": 0.0, "end": 1.0, "text": "Hello."}]))
    _settle(steps, 2)
    q.pause()
    wait_for(lambda: q.snapshot()["running_job_id"] is None)
    assert q.snapshot()["progress"] is None and q.text_event() is None
    steps.started.clear()
    clock.now += 100
    _start(q, steps)
    wait_for(lambda: q.snapshot()["progress"] is not None)
    assert q.snapshot()["progress"]["elapsed"] == 0 and q.text_event()["fragments"] == []


def test_the_steps_times_of_a_finished_job_are_kept(env):
    q, store, steps, clock, events, job = env
    _start(q, steps)
    steps.do(("meta", {"device": "cuda"}))
    steps.do(("step", "Loading models…"))
    _settle(steps, 1)
    clock.now += 6
    steps.do(("step", "Transcribing audio…"))
    _settle(steps, 2)
    clock.now += 22
    steps.do(("meta", {"audio_seconds": 600.0}))
    steps.finish()
    wait_for(lambda: q.snapshot()["running_job_id"] is None)
    assert store.recent_step_times(job, "cuda") == [{"load": 6.0, "transcribe": 22.0}]


def test_a_job_that_did_not_finish_keeps_no_times(env):
    q, store, steps, clock, events, job = env
    _start(q, steps)
    steps.do(("meta", {"device": "cuda"}))
    steps.do(("step", "Loading models…"))
    _settle(steps, 1)
    q.pause()
    wait_for(lambda: q.snapshot()["running_job_id"] is None)
    assert store.recent_step_times(job, "cuda") == []


def test_before_any_history_the_device_weighs_the_steps(env):
    from app.services.job_progress import CPU_WEIGHTS
    q, store, steps, clock, events, job = env
    _start(q, steps)
    steps.do(("meta", {"device": "cpu"}))
    steps.do(("step", "Aligning words…"))
    _settle(steps, 1)
    weights = CPU_WEIGHTS
    expected = (weights["load"] + weights["transcribe"]) / sum(weights.values())
    assert q.snapshot()["progress"]["fraction"] == pytest.approx(expected)


def test_past_jobs_on_the_device_weigh_the_steps(env):
    q, store, steps, clock, events, job = env
    for i in range(3):
        store.record_step_times({**job, "id": f"past{i}"}, "cpu",
                                {"load": 10, "transcribe": 10, "align": 10, "diarize": 10, "voices": 10,
                                 "build": 10, "save": 40})
    _start(q, steps)
    steps.do(("meta", {"device": "cpu"}))
    steps.do(("step", "Transcribing audio…"))
    _settle(steps, 1)
    assert q.snapshot()["progress"]["fraction"] == pytest.approx(0.1)


def test_a_failing_history_never_fails_the_job(env, monkeypatch):
    q, store, steps, clock, events, job = env
    monkeypatch.setattr(store, "record_step_times", lambda *a, **k: (_ for _ in ()).throw(OSError("disk full")))
    _start(q, steps)
    steps.do(("meta", {"device": "cuda"}))
    steps.finish(42)
    wait_for(lambda: any(e["type"] == "job_done" for e in events))
    assert [e["transcript_id"] for e in events if e["type"] == "job_done"] == [42]


def test_while_the_models_load_the_snapshot_goes_out_by_the_clock(env):
    q, store, steps, clock, events, job = env
    _start(q, steps)
    steps.do(("step", "Loading models…"))
    _settle(steps, 1)
    clock.now += 3
    before = len(events)
    wait_for(lambda: len(events) > before + 1, timeout=3)
    progress = events[-1]["progress"]
    assert progress["fraction"] == pytest.approx(DEFAULT_WEIGHTS["load"] * 0.5 / sum(DEFAULT_WEIGHTS.values()))


def test_no_snapshots_by_the_clock_while_a_step_reports_its_share(env):
    q, store, steps, clock, events, job = env
    _start(q, steps)
    steps.do(("step", "Transcribing audio…"))
    _settle(steps, 1)
    before = len(events)
    import time
    time.sleep(1.2)
    assert len(events) == before
