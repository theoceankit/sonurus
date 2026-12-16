"""TranscriptionQueue — pause/start, start mode, recording, retry, delete,
reorder. The pipeline is replaced by a Runner the test controls."""
import sqlite3
import threading
import time

import pytest

from app.api.schemas import JobDoneEvent, JobFailedEvent, QueueSnapshot, TextFragmentsEvent
from app.services import transcription_queue
from app.services.job_store import JobStore
from app.services.transcription_queue import (
    JobNotFailed, JobNotFound, JobRunning, QueueBusy, TranscriptionQueue,
)
from app.services.pipeline_process import PipelineInterrupted
from app.services.transcription_service import AlignmentModelMissingError
from queue_helpers import Runner, wait_for


@pytest.fixture
def env(tmp_path):
    recordings = tmp_path / "recordings"
    recordings.mkdir()
    store = JobStore(db_path=str(tmp_path / "db.sqlite"))
    runner = Runner()
    queues = []

    def make(start_paused=True):
        """start_paused: jobs wait until the test starts the queue (the
        start-up rule itself is tested with start_paused=False)."""
        q = TranscriptionQueue(store, runner, recordings_dir=recordings)
        if start_paused:
            q.pause()
        q.start_worker()
        queues.append(q)
        return q

    yield make, store, runner, recordings
    for q in queues:
        q.stop_worker()


def _add(q, recordings, title, **kw):
    path = recordings / f"sonorus-import-{title}.wav"
    path.write_bytes(b"x")
    return q.add(audio_path=str(path), title=title, whisper_model=kw.get("model", "small"),
                 language=kw.get("language"))


def titles(q, status=None):
    return [j["title"] for j in q.snapshot()["jobs"] if status is None or j["status"] == status]


def idle(q):
    """Nothing running and nothing the worker could start now."""
    s = q.snapshot()
    return s["running_job_id"] is None and (s["paused"] or not titles(q, "waiting"))


# ── Initial state ─────────────────────────────────────────────────────────────

def test_a_new_empty_queue_runs_in_auto_mode(env):
    """Nothing left over to protect: new jobs start right away."""
    make, _, runner, recordings = env
    q = make(start_paused=False)
    assert q.snapshot() == {"type": "snapshot", "paused": False, "paused_by_recording": False,
                            "recording": None, "start_mode": "auto", "running_job_id": None,
                            "step": None, "progress": None, "jobs": []}
    _add(q, recordings, "a")
    wait_for(lambda: runner.started == ["a"])


def test_a_new_empty_queue_waits_in_manual_mode(env):
    make, store, runner, recordings = env
    store.set_setting("start_mode", "manual")
    q = make(start_paused=False)
    assert q.snapshot()["paused"] is True
    _add(q, recordings, "a")
    time.sleep(0.1)
    assert runner.started == []


def test_only_failed_jobs_left_do_not_pause_a_new_queue(env):
    make, store, runner, recordings = env
    job = store.add(audio_path="/rec/a.wav", title="a", whisper_model="small", language=None)
    store.update(job["id"], status="failed", error="boom")
    q = make(start_paused=False)
    assert q.snapshot()["paused"] is False
    time.sleep(0.1)
    assert runner.started == []  # failed jobs wait for Retry


def test_after_a_restart_the_queue_is_paused_and_an_interrupted_job_waits(env):
    make, store, runner, recordings = env
    job = store.add(audio_path="/rec/a.wav", title="a", whisper_model="small", language=None)
    store.update(job["id"], status="running")
    q = make(start_paused=False)
    assert q.snapshot()["paused"] is True
    assert [j["status"] for j in q.snapshot()["jobs"]] == ["waiting"]
    time.sleep(0.1)
    assert runner.started == []


def test_start_runs_waiting_jobs_in_order_and_removes_finished_ones(env):
    make, store, runner, recordings = env
    q = make()
    events = []
    q.subscribe(events.append)
    _add(q, recordings, "a"), _add(q, recordings, "b")
    time.sleep(0.1)
    assert runner.started == []  # paused
    q.start()
    wait_for(lambda: len([e for e in events if e["type"] == "job_done"]) == 2)
    assert runner.started == ["a", "b"]
    done = [e for e in events if e["type"] == "job_done"]
    assert [(e["title"], e["transcript_id"]) for e in done] == [("a", 101), ("b", 102)]
    assert store.list() == []


def test_a_finished_job_keeps_its_audio(env):
    make, _, _, recordings = env
    q = make()
    job = _add(q, recordings, "a")
    q.start()
    wait_for(lambda: q.snapshot()["jobs"] == [])
    assert (recordings / "sonorus-import-a.wav").exists()
    assert job["audio_path"].endswith("sonorus-import-a.wav")


# ── Start mode ────────────────────────────────────────────────────────────────

def test_auto_an_empty_running_queue_picks_up_new_jobs(env):
    make, _, runner, recordings = env
    q = make()
    q.start()
    time.sleep(0.05)
    assert q.snapshot()["paused"] is False
    _add(q, recordings, "a")
    wait_for(lambda: runner.started == ["a"] and idle(q))
    assert q.snapshot()["paused"] is False


def test_auto_a_paused_queue_stays_paused_when_a_job_is_added(env):
    make, _, runner, recordings = env
    q = make()
    q.start()
    q.pause()
    _add(q, recordings, "a")
    time.sleep(0.1)
    assert runner.started == [] and q.snapshot()["paused"] is True


def test_manual_runs_everything_waiting_then_pauses_itself(env):
    make, _, runner, recordings = env
    q = make()
    q.set_start_mode("manual")
    _add(q, recordings, "a"), _add(q, recordings, "b")
    q.start()
    wait_for(lambda: q.snapshot()["paused"])
    assert runner.started == ["a", "b"]
    _add(q, recordings, "c")
    time.sleep(0.1)
    assert runner.started == ["a", "b"]


def test_manual_a_job_added_while_running_is_picked_up(env):
    make, _, runner, recordings = env
    q = make()
    q.set_start_mode("manual")
    runner.hold("a")
    _add(q, recordings, "a")
    q.start()
    wait_for(lambda: runner.started == ["a"])
    _add(q, recordings, "b")
    runner.release("a")
    wait_for(lambda: q.snapshot()["paused"])
    assert runner.started == ["a", "b"]


def test_manual_start_with_nothing_waiting_pauses_again(env):
    make, *_ = env
    q = make()
    q.set_start_mode("manual")
    q.start()
    wait_for(lambda: q.snapshot()["paused"])


def test_switching_to_manual_pauses_an_idle_running_queue(env):
    make, *_ = env
    q = make()
    q.start()
    time.sleep(0.05)
    q.set_start_mode("manual")
    wait_for(lambda: q.snapshot()["paused"])
    assert q.snapshot()["start_mode"] == "manual"


def test_start_mode_is_stored(env, tmp_path):
    make, store, runner, recordings = env
    make().set_start_mode("manual")
    q2 = TranscriptionQueue(store, runner, recordings_dir=recordings)
    assert q2.snapshot()["start_mode"] == "manual"


def test_unknown_start_mode_is_rejected(env):
    make, *_ = env
    with pytest.raises(ValueError):
        make().set_start_mode("sometimes")


# ── Pause ─────────────────────────────────────────────────────────────────────

def test_pause_interrupts_the_running_job_which_runs_again_from_the_start(env):
    make, _, runner, recordings = env
    q = make()
    runner.hold("a")
    _add(q, recordings, "a"), _add(q, recordings, "b")
    q.start()
    wait_for(lambda: runner.started == ["a"])
    q.pause()
    wait_for(lambda: idle(q))
    assert runner.cancelled == ["a"]
    assert [(j["title"], j["status"]) for j in q.snapshot()["jobs"]] == [("a", "waiting"), ("b", "waiting")]
    runner.release("a")
    q.start()
    wait_for(lambda: q.snapshot()["jobs"] == [])
    assert runner.started == ["a", "a", "b"]


def test_snapshot_shows_the_running_job_and_its_step(env):
    make, _, runner, recordings = env
    q = make()
    runner.hold("a")
    job = _add(q, recordings, "a")
    q.start()
    wait_for(lambda: q.snapshot()["step"] == "Transcribing audio…")
    s = q.snapshot()
    assert s["running_job_id"] == job["id"]
    assert s["jobs"][0]["status"] == "running"
    assert q.is_running() is True
    runner.release("a")
    wait_for(lambda: idle(q))
    assert q.is_running() is False and q.snapshot()["step"] is None


# ── Failures and retry ────────────────────────────────────────────────────────

def test_a_failed_job_moves_to_the_end_and_the_queue_goes_on(env):
    make, _, runner, recordings = env
    q = make()
    events = []
    q.subscribe(events.append)
    runner.outcomes["a"] = RuntimeError("Unexpected token in the model output")
    _add(q, recordings, "a"), _add(q, recordings, "b"), _add(q, recordings, "c")
    q.start()
    wait_for(lambda: titles(q) == ["a"] and idle(q) and any(e["type"] == "job_failed" for e in events))
    [failed] = q.snapshot()["jobs"]
    assert failed["status"] == "failed" and failed["error"] == "Unexpected token in the model output"
    assert runner.started == ["a", "b", "c"]  # a is not retried by itself
    [ev] = [e for e in events if e["type"] == "job_failed"]
    assert (ev["title"], ev["error"], ev["error_code"]) == ("a", "Unexpected token in the model output", None)


def test_events_match_the_models_the_new_ui_types_come_from(env):
    make, _, runner, recordings = env
    q = make()
    events = []
    q.subscribe(events.append)
    runner.outcomes["bad"] = RuntimeError("boom")
    runner.texts["good"] = [{"start": 0.0, "end": 1.5, "text": "Hello."}]
    _add(q, recordings, "good"), _add(q, recordings, "bad")
    q.start()
    wait_for(lambda: idle(q) and {e["type"] for e in events} >= {"job_done", "job_failed", "text_fragments"})
    models = {"snapshot": QueueSnapshot, "job_done": JobDoneEvent, "job_failed": JobFailedEvent,
              "text_fragments": TextFragmentsEvent}
    for event in events:
        # Compared whole, so a field the model lacks is caught too.
        assert models[event["type"]].model_validate(event).model_dump() == event


def test_failed_jobs_are_skipped_and_sit_after_waiting_ones(env):
    make, _, runner, recordings = env
    q = make()
    runner.outcomes["a"] = RuntimeError("boom")
    runner.hold("b")
    _add(q, recordings, "a"), _add(q, recordings, "b")
    q.start()
    wait_for(lambda: runner.started == ["a", "b"])
    q.pause()
    _add(q, recordings, "c")
    assert titles(q) == ["b", "a", "c"]
    runner.release("b")
    q.start()
    wait_for(lambda: titles(q) == ["a"] and idle(q))
    assert runner.started == ["a", "b", "b", "c"]


def test_missing_alignment_model_is_a_structured_failure(env):
    make, _, runner, recordings = env
    q = make()
    runner.outcomes["a"] = AlignmentModelMissingError("de")
    _add(q, recordings, "a")
    q.start()
    wait_for(lambda: titles(q, "failed") == ["a"])
    job = q.snapshot()["jobs"][0]
    assert (job["error_code"], job["error_language"]) == ("alignment_model_missing", "de")


def test_a_language_without_an_alignment_model_is_a_structured_failure(env):
    from app.services.model_service import LanguageNotSupportedError
    make, events, runner, recordings = env
    q = make()
    runner.outcomes["a"] = LanguageNotSupportedError("bg")
    _add(q, recordings, "a")
    q.start()
    wait_for(lambda: titles(q, "failed") == ["a"])
    job = q.snapshot()["jobs"][0]
    assert (job["error_code"], job["error_language"]) == ("language_not_supported", "bg")
    assert '"bg"' in job["error"]


def test_retry_puts_a_failed_job_back_at_the_end(env):
    make, _, runner, recordings = env
    q = make()
    runner.outcomes["a"] = RuntimeError("boom")
    a = _add(q, recordings, "a")
    q.start()
    wait_for(lambda: titles(q, "failed") == ["a"])
    q.pause()
    b = _add(q, recordings, "b")
    q.retry(a["id"])
    jobs = q.snapshot()["jobs"]
    assert [(j["title"], j["status"]) for j in jobs] == [("b", "waiting"), ("a", "waiting")]
    assert jobs[1]["error"] is None and jobs[1]["error_code"] is None
    runner.outcomes["a"] = 7
    q.start()
    wait_for(lambda: q.snapshot()["jobs"] == [])
    assert runner.started == ["a", "b", "a"]


def test_retry_needs_a_failed_job(env):
    make, _, _, recordings = env
    q = make()
    job = _add(q, recordings, "a")
    with pytest.raises(JobNotFailed):
        q.retry(job["id"])
    with pytest.raises(JobNotFound):
        q.retry("nope")


# ── Delete ────────────────────────────────────────────────────────────────────

def test_delete_a_waiting_job_removes_it_and_its_audio(env):
    make, store, _, recordings = env
    q = make()
    a, b = _add(q, recordings, "a"), _add(q, recordings, "b")
    assert q.delete(a["id"]) is True
    assert titles(q) == ["b"]
    assert not (recordings / "sonorus-import-a.wav").exists()
    assert (recordings / "sonorus-import-b.wav").exists()


def test_delete_removes_a_live_recording_too(env):
    make, _, _, recordings = env
    q = make()
    rec = recordings / "sonorus-rec-1.webm"
    rec.write_bytes(b"x")
    job = q.add(audio_path=str(rec), title="rec", whisper_model="small", language=None)
    q.delete(job["id"])
    assert not rec.exists()


def test_delete_never_touches_audio_outside_the_recordings_dir(env, tmp_path):
    make, *_ = env
    q = make()
    original = tmp_path / "meeting.wav"
    original.write_bytes(b"x")
    job = q.add(audio_path=str(original), title="m", whisper_model="small", language=None)
    q.delete(job["id"])
    assert original.exists()


def test_delete_a_running_job_stops_it_and_the_queue_goes_on(env):
    make, _, runner, recordings = env
    q = make()
    runner.hold("a")
    a = _add(q, recordings, "a")
    _add(q, recordings, "b")
    q.start()
    wait_for(lambda: runner.started == ["a"])
    assert q.delete(a["id"]) is True
    assert runner.cancelled == ["a"]
    assert not (recordings / "sonorus-import-a.wav").exists()
    wait_for(lambda: q.snapshot()["jobs"] == [])
    assert runner.started == ["a", "b"]


def test_delete_unknown_job(env):
    make, *_ = env
    assert make().delete("nope") is False


def test_delete_many_removes_them_with_their_audio_and_publishes_once(env):
    make, _, _, recordings = env
    q = make()
    a, b, c = (_add(q, recordings, t) for t in "abc")
    original = recordings.parent / "kept.wav"
    original.write_bytes(b"x")
    over = q.add(audio_path=str(original), title="over", whisper_model="small", language=None,
                 kind="transcribe_again", transcript_id=7)
    events = []
    q.subscribe(events.append)
    assert q.delete_many([a["id"], c["id"], over["id"], "nope"]) == 3
    assert titles(q) == ["b"]
    assert not (recordings / "sonorus-import-a.wav").exists()
    assert not (recordings / "sonorus-import-c.wav").exists()
    assert (recordings / "sonorus-import-b.wav").exists()
    assert original.exists()  # the audio of a finished recording stays
    assert [e["type"] for e in events] == ["snapshot"]


def test_delete_many_with_the_running_job_stops_it_and_the_queue_goes_on(env):
    make, _, runner, recordings = env
    q = make()
    runner.hold("a")
    a, b, _ = (_add(q, recordings, t) for t in "abc")
    q.start()
    wait_for(lambda: runner.started == ["a"])
    assert q.delete_many([b["id"], a["id"]]) == 2
    assert runner.cancelled == ["a"]
    assert not (recordings / "sonorus-import-a.wav").exists()
    wait_for(lambda: q.snapshot()["jobs"] == [])
    assert runner.started == ["a", "c"]  # b went before it could start


def test_delete_many_of_jobs_already_gone(env):
    make, *_ = env
    assert make().delete_many(["nope", "gone"]) == 0


# ── Edit and reorder ──────────────────────────────────────────────────────────

def test_update_a_waiting_job(env):
    make, _, _, recordings = env
    q = make()
    job = _add(q, recordings, "a", language="ru")
    q.update(job["id"], title="Sync", whisper_model="large-v3", language=None)
    got = q.snapshot()["jobs"][0]
    assert (got["title"], got["whisper_model"], got["language"]) == ("Sync", "large-v3", None)


def test_update_a_failed_job(env):
    make, _, runner, recordings = env
    q = make()
    runner.outcomes["a"] = RuntimeError("boom")
    job = _add(q, recordings, "a")
    q.start()
    wait_for(lambda: titles(q, "failed") == ["a"])
    q.update(job["id"], whisper_model="small")
    assert q.snapshot()["jobs"][0]["status"] == "failed"


def test_update_the_running_job_is_refused(env):
    make, _, runner, recordings = env
    q = make()
    runner.hold("a")
    job = _add(q, recordings, "a")
    q.start()
    wait_for(lambda: runner.started == ["a"])
    with pytest.raises(JobRunning):
        q.update(job["id"], title="x")
    with pytest.raises(JobNotFound):
        q.update("nope", title="x")
    runner.release("a")


def test_reorder_changes_what_runs_next(env):
    make, _, runner, recordings = env
    q = make()
    a, b, c = (_add(q, recordings, t) for t in "abc")
    q.reorder([c["id"], a["id"], b["id"]])
    assert titles(q) == ["c", "a", "b"]
    q.start()
    wait_for(lambda: q.snapshot()["jobs"] == [])
    assert runner.started == ["c", "a", "b"]
    with pytest.raises(ValueError):
        q.reorder(["nope"])


# ── Live recording ────────────────────────────────────────────────────────────

def test_recording_pauses_and_interrupts_then_auto_resumes(env):
    make, _, runner, recordings = env
    q = make()
    runner.hold("a")
    _add(q, recordings, "a")
    q.start()
    wait_for(lambda: runner.started == ["a"])
    q.recording_started(REC)
    wait_for(lambda: idle(q))
    s = q.snapshot()
    assert (s["paused"], s["paused_by_recording"], s["recording"]) == (True, True, REC)
    assert runner.cancelled == ["a"]
    _add(q, recordings, "dropped")  # imports are allowed while recording
    _add(q, recordings, "rec")      # the new recording goes to the end
    time.sleep(0.05)
    assert runner.started == ["a"]
    runner.release("a")
    q.recording_stopped()
    s = q.snapshot()
    assert (s["paused"], s["paused_by_recording"], s["recording"]) == (False, False, None)
    wait_for(lambda: q.snapshot()["jobs"] == [])
    assert runner.started == ["a", "a", "dropped", "rec"]


REC = {"phase": "live", "title": "Standup", "started_at": 1000.0, "sources": ["mic"]}


def test_a_recording_change_is_published_and_its_events_come_before_the_snapshot(env):
    make, *_ = env
    q = make()
    events = []
    q.subscribe(events.append)
    q.recording_started({**REC, "phase": "starting"})
    q.recording_updated(REC)
    assert q.snapshot()["recording"] == REC
    assert events[-1]["recording"] == REC
    events.clear()
    q.recording_stopped({"type": "recording_failed", "title": "Standup", "error": "x"})
    assert [e["type"] for e in events] == ["recording_failed", "snapshot"]
    assert events[-1]["recording"] is None


def test_recording_while_already_paused_does_not_resume_afterwards(env):
    make, _, runner, recordings = env
    q = make()
    q.start()
    q.pause()
    q.recording_started(REC)
    assert q.snapshot()["paused_by_recording"] is False
    q.recording_stopped()
    _add(q, recordings, "a")
    time.sleep(0.05)
    assert q.snapshot()["paused"] is True and runner.started == []


def test_user_pause_during_recording_stays_after_it(env):
    make, *_ = env
    q = make()
    q.start()
    q.recording_started(REC)
    q.pause()
    q.recording_stopped()
    assert q.snapshot()["paused"] is True


def test_manual_mode_does_not_resume_after_a_recording(env):
    make, _, runner, recordings = env
    q = make()
    q.set_start_mode("manual")
    runner.hold("a")
    _add(q, recordings, "a")
    q.start()
    wait_for(lambda: runner.started == ["a"])
    q.recording_started(REC)
    q.recording_stopped()
    time.sleep(0.05)
    assert q.snapshot()["paused"] is True
    runner.release("a")


def test_start_during_a_recording_is_the_users_choice(env):
    make, _, runner, recordings = env
    q = make()
    q.start()
    q.recording_started(REC)
    q.start()
    _add(q, recordings, "a")
    wait_for(lambda: runner.started == ["a"])
    q.recording_stopped()
    assert q.snapshot()["paused"] is False


# ── Busy state, reset, events, shutdown ───────────────────────────────────────

def test_hold_refuses_while_a_job_runs_and_blocks_new_starts(env):
    make, _, runner, recordings = env
    q = make()
    runner.hold("a")
    _add(q, recordings, "a")
    q.start()
    wait_for(lambda: runner.started == ["a"])
    with pytest.raises(QueueBusy):
        with q.hold():
            pass
    runner.release("a")
    wait_for(lambda: idle(q))
    with q.hold():
        _add(q, recordings, "b")
        time.sleep(0.1)
        assert runner.started == ["a"]
        assert q.clear() == 1
    assert q.snapshot()["jobs"] == []


def test_subscribers_get_a_snapshot_on_every_change(env):
    make, _, _, recordings = env
    q = make()
    events = []
    unsubscribe = q.subscribe(events.append)
    job = _add(q, recordings, "a")
    assert events[-1]["type"] == "snapshot" and events[-1]["jobs"][0]["id"] == job["id"]
    q.start()
    assert events[-1]["paused"] is False
    unsubscribe()
    count = len(events)
    q.pause()
    assert len(events) == count


def test_stop_worker_interrupts_the_running_job_and_keeps_it(env):
    make, store, runner, recordings = env
    q = make()
    runner.hold("a")
    _add(q, recordings, "a")
    q.start()
    wait_for(lambda: runner.started == ["a"])
    q.stop_worker()
    assert runner.cancelled == ["a"]
    assert [j["status"] for j in store.list()] == ["waiting"]


def test_snapshots_reach_a_subscriber_in_order(env):
    """Worker and API threads publish at the same time; the last snapshot a
    subscriber gets must be the current state."""
    make, _, runner, recordings = env
    q = make()
    last = []
    q.subscribe(lambda e: e["type"] == "snapshot" and last.append(e))
    q.start()

    def churn(n):
        for i in range(20):
            _add(q, recordings, f"{n}-{i}")

    threads = [threading.Thread(target=churn, args=(n,)) for n in range(4)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    wait_for(lambda: q.snapshot()["jobs"] == [] and idle(q))
    time.sleep(0.05)
    assert last[-1]["jobs"] == [] and last[-1]["running_job_id"] is None


def test_a_job_that_errors_while_the_backend_stops_waits_instead_of_failing(env):
    """On shutdown the child may die before it is cancelled (exit code -15):
    that is an interruption, not a failed job."""
    make, store, runner, recordings = env
    q = make()
    gate = threading.Event()

    def dies_on_shutdown(job, on_progress, cancel_event):
        gate.set()
        cancel_event.wait(5)
        raise RuntimeError("Transcription process exited unexpectedly (code -15)")

    q._run_job = dies_on_shutdown
    _add(q, recordings, "a")
    q.start()
    assert gate.wait(5)
    q.stop_worker()
    assert [(j["status"], j["error"]) for j in store.list()] == [("waiting", None)]


def test_a_job_interrupted_from_outside_waits_and_the_queue_pauses(env):
    make, _, runner, recordings = env
    q = make()
    events = []
    q.subscribe(events.append)
    runner.outcomes["a"] = PipelineInterrupted()
    _add(q, recordings, "a"), _add(q, recordings, "b")
    q.start()
    wait_for(lambda: q.snapshot()["paused"] and idle(q))
    assert [(j["title"], j["status"], j["error"]) for j in q.snapshot()["jobs"]] == \
        [("a", "waiting", None), ("b", "waiting", None)]
    assert runner.started == ["a"]
    assert not any(e["type"] == "job_failed" for e in events)


# ── Restart of the backend (GPU acceleration applied or removed) ─────────────

def test_prepare_restart_on_an_idle_queue_holds_it_and_resumes_after_the_restart(env):
    """The backend restarts with jobs waiting; a queue that was running goes on."""
    make, store, runner, recordings = env
    q = make(start_paused=False)
    assert q.prepare_restart() is True
    _add(q, recordings, "a")
    time.sleep(0.1)
    assert runner.started == [], "no job starts once a restart is prepared"
    q.stop_worker()

    after = make(start_paused=False)
    assert after.snapshot()["paused"] is False
    wait_for(lambda: runner.started == ["a"])


def test_prepare_restart_while_a_job_runs_waits_for_it_and_starts_no_other(env):
    make, store, runner, recordings = env
    q = make()
    runner.hold("a")
    _add(q, recordings, "a")
    _add(q, recordings, "b")
    q.start()
    wait_for(lambda: runner.started == ["a"])

    assert q.prepare_restart() is False
    assert runner.cancelled == [], "the running job is not interrupted"
    runner.release("a")
    wait_for(lambda: q.snapshot()["running_job_id"] is None)
    time.sleep(0.1)
    assert runner.started == ["a"], "b waits for the restart"
    assert q.prepare_restart() is True
    q.stop_worker()

    after = make(start_paused=False)
    wait_for(lambda: runner.started == ["a", "b"])


def test_a_paused_queue_stays_paused_after_the_restart(env):
    make, store, runner, recordings = env
    q = make()
    _add(q, recordings, "a")
    assert q.prepare_restart() is True
    q.stop_worker()

    after = make(start_paused=False)
    assert after.snapshot()["paused"] is True
    time.sleep(0.1)
    assert runner.started == []


def test_the_resume_after_a_restart_is_used_once(env):
    make, store, runner, recordings = env
    q = make(start_paused=False)
    assert q.prepare_restart() is True
    q.stop_worker()
    make(start_paused=False).stop_worker()
    store.add(audio_path="/rec/a.wav", title="a", whisper_model="small", language=None)

    later = make(start_paused=False)
    assert later.snapshot()["paused"] is True, "an ordinary start with jobs waiting comes up paused"


def test_an_old_resume_mark_is_ignored(env):
    """The app quit instead of restarting the backend: a later start is an ordinary one."""
    make, store, runner, recordings = env
    store.add(audio_path="/rec/a.wav", title="a", whisper_model="small", language=None)
    store.set_setting("resume_after_restart", str(time.time() - 3600))
    q = make(start_paused=False)
    assert q.snapshot()["paused"] is True


# ── A prepared restart that does not happen ──────────────────────────────────

def test_a_prepared_restart_lapses_when_nobody_asks_again(env, monkeypatch):
    """The app stopped asking (its restart failed, or the window is gone):
    the queue goes on, and its next start is an ordinary one."""
    monkeypatch.setattr(transcription_queue, "RESTART_LEASE", 0.3)
    make, store, runner, recordings = env
    q = make(start_paused=False)
    assert q.prepare_restart() is True
    _add(q, recordings, "a")
    time.sleep(0.1)
    assert runner.started == []
    wait_for(lambda: runner.started == ["a"], timeout=3)
    assert store.get_setting("resume_after_restart", "") == ""


def test_asking_again_keeps_the_restart_prepared(env, monkeypatch):
    monkeypatch.setattr(transcription_queue, "RESTART_LEASE", 0.3)
    make, store, runner, recordings = env
    q = make(start_paused=False)
    assert q.prepare_restart() is True
    _add(q, recordings, "a")
    for _ in range(8):
        time.sleep(0.1)
        assert q.prepare_restart() is True
    assert runner.started == []


def test_a_cancelled_restart_lets_the_queue_go_on_at_once(env):
    make, store, runner, recordings = env
    q = make(start_paused=False)
    assert q.prepare_restart() is True
    _add(q, recordings, "a")
    time.sleep(0.1)
    q.cancel_restart()
    wait_for(lambda: runner.started == ["a"], timeout=1)
    assert store.get_setting("resume_after_restart", "") == ""


# ── Storage errors in the worker ─────────────────────────────────────────────

def _disk_full(*_, **__):
    raise sqlite3.OperationalError("database or disk is full")


def test_a_storage_error_while_recording_a_failure_pauses_the_queue_and_keeps_the_worker(env, monkeypatch):
    make, store, runner, recordings = env
    q = make()
    runner.outcomes["a"] = RuntimeError("boom")
    _add(q, recordings, "a")
    _add(q, recordings, "b")
    real_update = store.update

    def update(job_id, **fields):
        if fields.get("status") == "failed":
            _disk_full()
        return real_update(job_id, **fields)

    monkeypatch.setattr(store, "update", update)
    q.start()
    wait_for(lambda: q.snapshot()["running_job_id"] is None and q.snapshot()["paused"])
    assert titles(q, "waiting") == ["a", "b"], "the job goes back to waiting"
    assert runner.started == ["a"]

    monkeypatch.setattr(store, "update", real_update)
    q.start()
    wait_for(lambda: runner.started == ["a", "a", "b"])


def test_a_storage_error_after_a_finished_job_pauses_the_queue_and_keeps_the_worker(env, monkeypatch):
    make, store, runner, recordings = env
    q = make()
    _add(q, recordings, "a")
    _add(q, recordings, "b")
    real_delete = store.delete
    monkeypatch.setattr(store, "delete", _disk_full)
    q.start()
    wait_for(lambda: q.snapshot()["running_job_id"] is None and q.snapshot()["paused"])
    assert runner.started == ["a"]

    monkeypatch.setattr(store, "delete", real_delete)
    store.delete(q.snapshot()["jobs"][0]["id"])
    q.start()
    wait_for(lambda: runner.started == ["a", "b"])


def test_a_storage_error_while_choosing_the_next_job_keeps_the_worker(env, monkeypatch):
    make, store, runner, recordings = env
    q = make()
    _add(q, recordings, "a")
    real_list = store.list
    failures = []

    def list_jobs():
        if threading.current_thread().name == "transcription-queue" and not failures:
            failures.append(1)
            _disk_full()
        return real_list()

    monkeypatch.setattr(store, "list", list_jobs)
    q.start()
    wait_for(lambda: failures and q.snapshot()["paused"])
    assert runner.started == []
    q.start()
    wait_for(lambda: runner.started == ["a"])


def test_deleting_a_running_job_returns_when_the_storage_fails(env, monkeypatch):
    make, store, runner, recordings = env
    q = make()
    runner.hold("a")
    job = _add(q, recordings, "a")
    q.start()
    wait_for(lambda: runner.started == ["a"])
    monkeypatch.setattr(store, "delete", _disk_full)

    result = {}

    def delete():
        try:
            result["value"] = q.delete(job["id"])
        except Exception as exc:
            result["error"] = exc

    caller = threading.Thread(target=delete, daemon=True)
    caller.start()
    caller.join(3)
    assert not caller.is_alive(), "DELETE must not hang"
    assert isinstance(result.get("error"), sqlite3.OperationalError)
    assert q.snapshot()["running_job_id"] is None


# ── Coded failures: the UI says why and what to do ────────────────────────────

class OutOfMemoryError(RuntimeError):
    """Named as torch.OutOfMemoryError (torch.cuda.OutOfMemoryError), which the queue knows by name."""


def _coded_failure(env, error):
    make, _, runner, recordings = env
    q = make()
    events = []
    q.subscribe(events.append)
    runner.outcomes["a"] = error
    _add(q, recordings, "a")
    q.start()
    wait_for(lambda: titles(q, "failed") == ["a"] and any(e["type"] == "job_failed" for e in events))
    [ev] = [e for e in events if e["type"] == "job_failed"]
    return q.snapshot()["jobs"][0], ev


@pytest.mark.parametrize("error,code", [
    (OutOfMemoryError("CUDA out of memory. Tried to allocate 2.00 GiB"), "out_of_memory"),
    (RuntimeError("CUDA failed with error out of memory"), "out_of_memory"),          # ctranslate2
    (RuntimeError("cuDNN error: CUDNN_STATUS_ALLOC_FAILED"), "out_of_memory"),
    (MemoryError("Unable to allocate 3.2 GiB for an array"), "out_of_ram"),
    (RuntimeError("std::bad_alloc"), "out_of_ram"),
], ids=["torch", "ctranslate2", "cudnn", "memory-error", "bad-alloc"])
def test_running_out_of_memory_is_a_coded_failure(env, error, code):
    job, ev = _coded_failure(env, error)
    assert (job["error_code"], job["error_language"]) == (code, None)
    assert job["error"] == str(error)  # the raw text stays, for the log
    assert ev["error_code"] == code


def test_an_unreadable_file_is_a_coded_failure(env):
    from app.services.audio_probe import AudioUnreadableError
    job, ev = _coded_failure(env, AudioUnreadableError("Invalid data found when processing input"))
    assert (job["error_code"], ev["error_code"]) == ("audio_unreadable", "audio_unreadable")
    assert job["error"] == "Invalid data found when processing input"


def test_a_failure_from_the_pipeline_child_keeps_its_code_and_language(env):
    from app.services.job_errors import JobFailed
    job, ev = _coded_failure(env, JobFailed("alignment_model_missing", "Alignment model …", "de"))
    assert (job["error_code"], job["error_language"], job["error"]) == ("alignment_model_missing", "de", "Alignment model …")
    assert (ev["error_code"], ev["error_language"]) == ("alignment_model_missing", "de")


def test_any_other_error_has_no_code(env):
    job, _ = _coded_failure(env, ValueError("something else"))
    assert (job["error_code"], job["error"]) == (None, "something else")
