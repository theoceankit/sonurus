"""DownloadEvents and DownloadJobs: the events of downloads for their WebSockets.
The routes that use them are tested in test_models_api.py and test_gpu_api.py."""
import threading
import time

from app.api.download_events import DownloadEvents, DownloadJobs


def test_every_reader_gets_every_event_from_its_own_position():
    events = DownloadEvents()
    events.put({"type": "progress", "pct": 10})
    events.put({"type": "done"})
    assert events.get(0, timeout=0) == {"type": "progress", "pct": 10}
    assert events.get(0, timeout=0) == {"type": "progress", "pct": 10}
    assert events.get(1, timeout=0) == {"type": "done"}


def test_latest_is_the_last_event_or_the_first_to_come():
    events = DownloadEvents()
    assert events.latest() == 0
    events.put({"type": "progress", "pct": 10})
    events.put({"type": "progress", "pct": 20})
    assert events.latest() == 1


def test_get_waits_for_an_event_and_gives_none_when_none_came():
    events = DownloadEvents()
    assert events.get(0, timeout=0.01) is None
    threading.Timer(0.02, events.put, args=({"type": "done"},)).start()
    started = time.monotonic()
    assert events.get(0, timeout=5) == {"type": "done"}
    assert time.monotonic() - started < 5


def test_jobs_keep_the_last_finished_and_every_running_one():
    jobs = DownloadJobs(kept=2)
    running = jobs.start("running")
    for job_id in ("a", "b", "c"):
        jobs.start(job_id)
        jobs.finish(job_id)
    assert jobs.get("a") is None
    assert jobs.get("b") is not None and jobs.get("c") is not None
    assert jobs.get("running") is running


def test_an_unknown_job_has_no_events():
    assert DownloadJobs().get("no-such-job") is None
