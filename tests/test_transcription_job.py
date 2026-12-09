"""run_job — one queued job: pipeline, then save + commit in the backend."""
import threading
from unittest.mock import MagicMock, patch

import pytest

import app.config as config
from app.services import pipeline_process
from app.services.pipeline_process import PipelineCancelled
from app.services.transcript_storage_service import TranscriptStorageService
from app.services.transcription_job import make_job_runner

JOB = {"id": "j1", "audio_path": "/rec/sonorus-import-1.wav", "title": "Weekly sync",
       "whisper_model": "small", "language": "en", "diarize": True}


def _analysis():
    """What the pipeline gives back: one sentence of one diarization speaker
    without a voice (too little speech), so it gets a new speaker."""
    return {"result": {"segments": [{"start": 0.0, "end": 1.0, "text": "hello", "speaker": "SPEAKER_00"}],
                       "language": "en"},
            "voices": {}, "turns": []}


@pytest.fixture(autouse=True)
def models_installed():
    """The pre-run model check (test_job_models.py) passes: no models on disk here."""
    with patch("app.services.transcription_job.require_job_models"):
        yield


@pytest.fixture(autouse=True)
def audio_readable(request):
    """The pre-run read of the file (test_audio_probe.py) passes: JOB's file does not exist."""
    with patch("app.services.transcription_job.probe_audio") as probe:
        yield probe


@pytest.fixture
def storage(tmp_path):
    return TranscriptStorageService(db_path=str(tmp_path / "db.sqlite"))


# ── In-process pipeline (tests' default, conftest) ────────────────────────────

def test_runs_the_pipeline_saves_with_the_job_title_and_commits(tmp_path):
    steps, saved = [], []
    controller = MagicMock()
    controller.analyse.return_value = _analysis()
    job_storage = MagicMock()
    job_storage.save.side_effect = lambda t, job_id=None, **times: setattr(t, "db_id", 42)
    run = make_job_runner(storage=MagicMock(), memory_db_path=str(tmp_path / "m.db"),
                          on_saved=lambda: saved.append(True))

    with patch("app.services.transcription_job.create_controller",
               return_value=(controller, job_storage)) as create, \
         patch("app.services.transcription_job.CommitService") as commit:
        assert run(JOB, steps.append, threading.Event()) == 42

    create.assert_called_once_with(device=config.DEVICE, whisper_model="small", diarize=True)
    controller.analyse.assert_called_once()
    assert controller.analyse.call_args.args[0] == JOB["audio_path"]
    assert controller.analyse.call_args.kwargs["language"] == "en"
    transcript = job_storage.save.call_args.args[0]
    assert transcript.title == "Weekly sync" and transcript.audio_path == JOB["audio_path"]
    assert [s.text for s in transcript.segments] == ["hello"]
    # Resolved and committed against memory read after the pipeline, not the
    # controller's, which was read when the job started.
    memory = commit.call_args.args[0]
    assert memory is not controller.memory_service and memory.db_path == str(tmp_path / "m.db")
    assert commit.call_args.args[1] is job_storage
    commit.return_value.commit_recognized_speakers.assert_called_once_with(transcript)
    assert steps == ["Loading models…", "Building transcript…", "Saving to database…"]
    assert saved == [True]


def test_cancel_after_the_pipeline_saves_nothing(tmp_path):
    cancel = threading.Event()
    controller = MagicMock()

    def pipeline(audio_path, on_progress, language=None, diarize=True):
        cancel.set()
        return _analysis()

    controller.analyse.side_effect = pipeline
    job_storage = MagicMock()
    run = make_job_runner(storage=MagicMock(), memory_db_path=str(tmp_path / "m.db"), on_saved=lambda: None)
    with patch("app.services.transcription_job.create_controller", return_value=(controller, job_storage)):
        with pytest.raises(PipelineCancelled):
            run(JOB, lambda step: None, cancel)
    job_storage.save.assert_not_called()


def test_models_are_released_when_the_pipeline_fails():
    controller = MagicMock()
    controller.analyse.side_effect = RuntimeError("CUDA out of memory")
    run = make_job_runner(storage=MagicMock(), memory_db_path="m.db", on_saved=lambda: None)
    with patch("app.services.transcription_job.create_controller", return_value=(controller, MagicMock())), \
         patch("torch.cuda.empty_cache") as empty_cache:
        with pytest.raises(RuntimeError, match="CUDA out of memory"):
            run(JOB, lambda step: None, threading.Event())
    assert controller.transcription_service.model is None
    assert controller.embedding_service.inference is None
    empty_cache.assert_called()


def test_models_are_released_when_cancelled_mid_pipeline():
    cancel = threading.Event()

    def on_progress(step):
        if cancel.is_set():
            raise PipelineCancelled()

    def pipeline(audio_path, on_progress, language=None, diarize=True):
        cancel.set()
        on_progress("Transcribing audio…")

    controller = MagicMock()
    controller.analyse.side_effect = pipeline
    run = make_job_runner(storage=MagicMock(), memory_db_path="m.db", on_saved=lambda: None)
    with patch("app.services.transcription_job.create_controller", return_value=(controller, MagicMock())), \
         patch("torch.cuda.empty_cache") as empty_cache:
        with pytest.raises(PipelineCancelled):
            run(JOB, on_progress, cancel)
    assert controller.transcription_service.model is None
    empty_cache.assert_called()


def test_a_failed_commit_still_returns_the_saved_transcript(tmp_path):
    """The transcript exists once saved; a retry would duplicate it."""
    controller = MagicMock()
    controller.analyse.return_value = _analysis()
    job_storage = MagicMock()
    job_storage.save.side_effect = lambda t, job_id=None, **times: setattr(t, "db_id", 5)
    run = make_job_runner(storage=MagicMock(), memory_db_path=str(tmp_path / "m.db"), on_saved=lambda: None)
    with patch("app.services.transcription_job.create_controller", return_value=(controller, job_storage)), \
         patch("app.services.transcription_job.CommitService") as commit:
        commit.return_value.commit_recognized_speakers.side_effect = RuntimeError("db locked")
        assert run(JOB, lambda step: None, threading.Event()) == 5


# ── Child-process pipeline (production) ───────────────────────────────────────

def test_subprocess_mode_loads_no_models_here_and_saves_through_storage(tmp_path, storage):
    seen = {}

    def runner(args, on_progress, cancel_event):
        seen.update(args)
        on_progress("Transcribing audio…")
        return _analysis()

    steps = []
    memory_db = str(tmp_path / "memory.db")
    run = make_job_runner(storage=storage, memory_db_path=memory_db, on_saved=lambda: None)
    with patch.object(pipeline_process, "RUN_PIPELINE_IN_SUBPROCESS", True), \
         patch("app.services.transcription_job.run_pipeline_process", side_effect=runner), \
         patch("app.services.transcription_job.create_controller") as create:
        transcript_id = run(JOB, steps.append, threading.Event())

    create.assert_not_called()
    assert seen == {"audio_path": JOB["audio_path"], "whisper_model": "small", "language": "en",
                    "diarize": True, "segments": None, "db_path": memory_db, "device": config.DEVICE}
    saved = storage.load(transcript_id)
    assert saved.title == "Weekly sync" and saved.audio_path == JOB["audio_path"]
    assert [s.text for s in saved.segments] == ["hello"]
    assert steps == ["Loading models…", "Transcribing audio…", "Building transcript…", "Saving to database…"]


def test_subprocess_mode_passes_the_cancel_event_through(storage):
    cancel = threading.Event()
    got = []

    def runner(args, on_progress, cancel_event):
        got.append(cancel_event)
        raise PipelineCancelled()

    run = make_job_runner(storage=storage, memory_db_path="m.db", on_saved=lambda: None)
    with patch.object(pipeline_process, "RUN_PIPELINE_IN_SUBPROCESS", True), \
         patch("app.services.transcription_job.run_pipeline_process", side_effect=runner):
        with pytest.raises(PipelineCancelled):
            run(JOB, lambda step: None, cancel)
    assert got == [cancel]
    assert storage.list_all() == []


# ── Waveform levels after saving ──────────────────────────────────────────────

def _run_in_process(tmp_path, ensure_levels):
    controller = MagicMock()
    controller.analyse.return_value = _analysis()
    job_storage = MagicMock()
    job_storage.save.side_effect = lambda t, job_id=None, **times: setattr(t, "db_id", 42)
    run = make_job_runner(storage=MagicMock(), memory_db_path=str(tmp_path / "m.db"), on_saved=lambda: None)
    with patch("app.services.transcription_job.create_controller", return_value=(controller, job_storage)), \
         patch("app.services.transcription_job.CommitService"), \
         patch("app.services.transcription_job.ensure_levels", ensure_levels):
        return run(JOB, lambda step: None, threading.Event())


def test_works_out_the_waveform_levels_of_the_saved_recording(tmp_path, monkeypatch):
    import app.config as config
    monkeypatch.setattr(config, "RECORDINGS_DIR", tmp_path / "recordings")
    ensure = MagicMock()

    assert _run_in_process(tmp_path, ensure) == 42

    ensure.assert_called_once_with(JOB["audio_path"], tmp_path / "recordings")


def test_failed_waveform_levels_do_not_fail_the_job(tmp_path):
    assert _run_in_process(tmp_path, MagicMock(side_effect=RuntimeError("ffmpeg died"))) == 42


def test_works_out_the_waveform_levels_before_saving(tmp_path):
    """The waveform takes seconds on a long recording; once the transcript is
    saved only quick steps are left."""
    order = []
    controller = MagicMock()
    controller.analyse.return_value = _analysis()
    job_storage = MagicMock()
    job_storage.save.side_effect = lambda t, job_id=None, **times: (order.append("save"), setattr(t, "db_id", 42))
    run = make_job_runner(storage=MagicMock(), memory_db_path=str(tmp_path / "m.db"), on_saved=lambda: None)
    with patch("app.services.transcription_job.create_controller", return_value=(controller, job_storage)), \
         patch("app.services.transcription_job.CommitService"), \
         patch("app.services.transcription_job.ensure_levels", side_effect=lambda *a: order.append("levels")):
        run(JOB, lambda step: None, threading.Event())
    assert order == ["levels", "save"]


# ── Saved once: the job leaves the queue with the save ────────────────────────

class _BackendDied(BaseException):
    """Stands for the backend process ending (quit, kill, crash) mid-job."""


@pytest.fixture
def same_db(tmp_path):
    """Jobs and transcripts in one database file, as in the app."""
    from app.services.job_store import JobStore
    db = str(tmp_path / "db.sqlite")
    recordings = tmp_path / "recordings"
    recordings.mkdir()
    audio = recordings / "sonorus-import-1.wav"
    audio.write_bytes(b"x")
    store = JobStore(db_path=db)
    job = store.add(audio_path=str(audio), title="Weekly sync", whisper_model="small", language="en")
    return store, TranscriptStorageService(db_path=db), job, db, recordings


def _subprocess_mode():
    from contextlib import ExitStack
    stack = ExitStack()
    stack.enter_context(patch.object(pipeline_process, "RUN_PIPELINE_IN_SUBPROCESS", True))
    stack.enter_context(patch("app.services.transcription_job.run_pipeline_process",
                              side_effect=lambda args, on_progress, cancel_event: _analysis()))
    stack.enter_context(patch("app.services.transcription_job.ensure_levels"))
    return stack


def test_the_job_is_gone_once_the_transcript_is_saved(same_db):
    store, storage, job, db, _ = same_db
    seen = []

    def commit(self, transcript):
        seen.append(store.get(job["id"]))

    run = make_job_runner(storage=storage, memory_db_path=db, on_saved=lambda: None)
    with _subprocess_mode(), \
         patch("app.services.transcription_job.CommitService.commit_recognized_speakers", commit):
        run(job, lambda step: None, threading.Event())

    assert seen == [None]


def test_the_transcript_keeps_when_its_live_recording_started_and_ended(same_db):
    store, storage, _, db, recordings = same_db
    audio = recordings / "sonorus-rec-1.wav"
    audio.write_bytes(b"x")
    job = store.add(audio_path=str(audio), title="Standup", whisper_model="small", language="en",
                    started_at="2026-12-09T15:30:00+01:00", ended_at="2026-12-09T16:05:12+01:00")
    run = make_job_runner(storage=storage, memory_db_path=db, on_saved=lambda: None)
    with _subprocess_mode():
        tid = run(store.get(job["id"]), lambda step: None, threading.Event())
    meta = storage.recording_meta(tid)
    assert (meta["started_at"], meta["ended_at"]) == ("2026-12-09T15:30:00+01:00", "2026-12-09T16:05:12+01:00")
    # The date of the recording is when it started, not when it was transcribed.
    assert meta["created_at"] == "2026-12-09T15:30:00+01:00"


def test_an_imported_recording_has_no_recording_time(same_db):
    store, storage, job, db, _ = same_db
    run = make_job_runner(storage=storage, memory_db_path=db, on_saved=lambda: None)
    with _subprocess_mode():
        tid = run(job, lambda step: None, threading.Event())
    meta = storage.recording_meta(tid)
    assert meta["started_at"] is None and meta["ended_at"] is None
    assert meta["created_at"]


def test_a_backend_that_dies_after_saving_does_not_run_the_job_again(same_db):
    from app.services.transcription_queue import TranscriptionQueue
    store, storage, job, db, recordings = same_db
    store.update(job["id"], status="running")  # as the queue's worker marks it

    def die(self, transcript):
        raise _BackendDied()

    run = make_job_runner(storage=storage, memory_db_path=db, on_saved=lambda: None)
    with _subprocess_mode(), \
         patch("app.services.transcription_job.CommitService.commit_recognized_speakers", die):
        with pytest.raises(_BackendDied):
            run(job, lambda step: None, threading.Event())

    # The next backend's queue: nothing left to run, the recording saved once.
    TranscriptionQueue(store, MagicMock(), recordings_dir=recordings)
    assert store.list() == []
    assert len(storage.list_all()) == 1


def test_a_failing_memory_reload_does_not_fail_the_saved_job(same_db):
    from app.services.transcription_queue import TranscriptionQueue
    from queue_helpers import wait_for
    store, storage, job, db, recordings = same_db

    def on_saved():
        raise RuntimeError("database is locked")

    events = []
    run = make_job_runner(storage=storage, memory_db_path=db, on_saved=on_saved)
    with _subprocess_mode():
        queue = TranscriptionQueue(store, run, recordings_dir=recordings)
        queue.subscribe(events.append)
        queue.start()
        queue.start_worker()
        try:
            wait_for(lambda: any(e["type"] in ("job_done", "job_failed") for e in events))
        finally:
            queue.stop_worker()

    assert [e["type"] for e in events if e["type"] in ("job_done", "job_failed")] == ["job_done"]
    assert store.list() == []
    assert len(storage.list_all()) == 1


# ── The file is read before any model loads ───────────────────────────────────

@pytest.mark.parametrize("in_child", [True, False])
def test_an_unreadable_file_fails_before_the_models_load(tmp_path, audio_readable, monkeypatch, in_child):
    from app.services.audio_probe import AudioUnreadableError
    monkeypatch.setattr(pipeline_process, "RUN_PIPELINE_IN_SUBPROCESS", in_child)
    audio_readable.side_effect = AudioUnreadableError("Invalid data found when processing input")
    steps = []
    run = make_job_runner(storage=MagicMock(), memory_db_path=str(tmp_path / "m.db"), on_saved=lambda: None)
    with patch("app.services.transcription_job.create_controller") as create, \
         patch("app.services.transcription_job.run_pipeline_process") as child:
        with pytest.raises(AudioUnreadableError):
            run(JOB, steps.append, threading.Event())
    audio_readable.assert_called_once_with(JOB["audio_path"])
    create.assert_not_called()
    child.assert_not_called()
    assert steps == []  # not even "Loading models…"


def test_the_models_are_checked_before_the_file(tmp_path, audio_readable):
    from app.services.model_service import ModelNotInstalledError
    run = make_job_runner(storage=MagicMock(), memory_db_path=str(tmp_path / "m.db"), on_saved=lambda: None)
    with patch("app.services.transcription_job.require_job_models",
               side_effect=ModelNotInstalledError("whisper_model_missing", "small")):
        with pytest.raises(ModelNotInstalledError):
            run(JOB, lambda step: None, threading.Event())
    audio_readable.assert_not_called()


# ── A live recording is linked to its calendar event ─────────────────────────

STANDUP_FEED = "\r\n".join([
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//test//EN", "X-WR-CALNAME:Work",
    "BEGIN:VEVENT", "UID:standup@x", "DTSTART:20261209T143000Z", "DTEND:20261209T150000Z", "SUMMARY:Standup",
    "ATTENDEE;CN=Ann:mailto:ann@x.org", "END:VEVENT", "END:VCALENDAR", ""])


def _calendar(db, tmp_path):
    from datetime import datetime, timezone
    from app.services.calendar_service import CalendarService
    calendars = CalendarService(db_path=db, files_dir=tmp_path / "calendars",
                                clock=lambda: datetime(2026, 12, 9, 12, 0, tzinfo=timezone.utc))
    calendars.add("file", feed=STANDUP_FEED)
    return calendars


def _live_job(store, recordings, started_at="2026-12-09T15:30:00+01:00", ended_at="2026-12-09T16:05:12+01:00"):
    audio = recordings / "sonorus-rec-1.wav"
    audio.write_bytes(b"x")
    return store.get(store.add(audio_path=str(audio), title="Standup", whisper_model="small", language="en",
                               started_at=started_at, ended_at=ended_at)["id"])


def _event(db, tid):
    import sqlite3
    with sqlite3.connect(db) as conn:
        row = conn.execute("SELECT uid, title FROM recording_events WHERE transcription_id = ?", (tid,)).fetchone()
    return row


def test_a_live_recording_is_linked_to_the_event_it_was_made_in(same_db, tmp_path):
    store, storage, _, db, recordings = same_db
    _calendar(db, tmp_path)
    run = make_job_runner(storage=storage, memory_db_path=db, on_saved=lambda: None)
    with _subprocess_mode():
        tid = run(_live_job(store, recordings), lambda step: None, threading.Event())
    assert _event(db, tid) == ("standup@x", "Standup")
    # The title stays the one of the job.
    assert storage.recording_meta(tid)["title"] == "Standup"


def test_a_live_recording_outside_any_event_is_not_linked(same_db, tmp_path):
    store, storage, _, db, recordings = same_db
    _calendar(db, tmp_path)
    run = make_job_runner(storage=storage, memory_db_path=db, on_saved=lambda: None)
    with _subprocess_mode():
        tid = run(_live_job(store, recordings, "2026-12-09T18:00:00+01:00", "2026-12-09T18:30:00+01:00"),
                  lambda step: None, threading.Event())
    assert _event(db, tid) is None


def test_an_import_is_not_linked(same_db, tmp_path):
    store, storage, job, db, _ = same_db
    _calendar(db, tmp_path)
    run = make_job_runner(storage=storage, memory_db_path=db, on_saved=lambda: None)
    with _subprocess_mode():
        tid = run(job, lambda step: None, threading.Event())
    assert _event(db, tid) is None


def test_a_failing_event_lookup_saves_the_recording_without_a_link(same_db, tmp_path):
    store, storage, _, db, recordings = same_db
    _calendar(db, tmp_path)
    run = make_job_runner(storage=storage, memory_db_path=db, on_saved=lambda: None)
    with _subprocess_mode(), \
         patch("app.services.event_link_service.EventLinkService.snapshot_for", side_effect=RuntimeError("locked")):
        job = _live_job(store, recordings)
        tid = run(job, lambda step: None, threading.Event())
    assert storage.recording_meta(tid) is not None
    assert _event(db, tid) is None
    assert store.get(job["id"]) is None
