"""Stub heavy ML packages so the test suite runs without them installed.

If a package is importable in the current environment (e.g. during local dev),
the stub is skipped and the real package is used instead.
"""
import os
import sys

# No test watches the real sound server for apps holding a microphone.
os.environ["SONORUS_MIC_WATCH"] = "0"


# Also when pytest loads this file as a plugin, before tests/ is on sys.path.
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ml_stubs import install_ml_stubs  # noqa: E402

install_ml_stubs()


# ModelService runs each snapshot_download in a child process in production.
# Tests patch huggingface_hub.snapshot_download, which only works in-process.
import app.services.model_service as _model_service  # noqa: E402
_model_service.RUN_DOWNLOADS_IN_SUBPROCESS = False

# The transcription pipeline runs in a child process in production. Tests
# patch create_controller in this process, which only works in-process.
import app.services.pipeline_process as _pipeline_process  # noqa: E402
_pipeline_process.RUN_PIPELINE_IN_SUBPROCESS = False

# No test may touch the network. Several API tests start a download without
# patching it; the download runs in a background thread that outlives the
# test (and any per-test patch), so the stubs are installed for the whole
# session. Tests that need specific behaviour still patch these themselves.
import huggingface_hub as _hf  # noqa: E402


def _no_network(*_args, **_kwargs):
    raise OSError("network access is disabled in tests")


_hf.snapshot_download = lambda *_args, **_kwargs: None
_hf.model_info = _no_network
# An alignment download lists the repo first to pick its files; a typical repo.
_hf.list_repo_files = lambda *_args, **_kwargs: [
    "config.json", "preprocessor_config.json", "vocab.json", "pytorch_model.bin",
]


# The real transcription queue lives in DB_PATH (the project root when no
# SONORUS_DATA_DIR is set). Every test gets a paused queue on its own
# database instead; tests that need a running one override it themselves.
import pytest  # noqa: E402


@pytest.fixture(autouse=True)
def _isolated_transcription_queue(tmp_path_factory):
    from app.api.dependencies import get_transcription_queue
    from app.api.main import app
    from app.services.job_store import JobStore
    from app.services.transcription_queue import TranscriptionQueue

    def never_runs(job, on_progress, cancel_event):
        raise AssertionError("the default test queue never runs jobs")

    # Not in tmp_path: some tests count what is in there.
    root = tmp_path_factory.mktemp("queue")
    queue = TranscriptionQueue(JobStore(db_path=str(root / "jobs.db")), never_runs,
                               recordings_dir=root / "recordings")
    queue.pause()  # an empty queue would otherwise come up running (auto mode)
    app.dependency_overrides[get_transcription_queue] = lambda: queue
    yield
    app.dependency_overrides.pop(get_transcription_queue, None)


# Services the app makes itself (the lifespan, which opens DB_PATH first of all
# in app.api.main.open_database(), a dependency without an override) open
# DB_PATH, the current directory when no SONORUS_DATA_DIR is set:
# every test gets a database of its own there, and no service made for one
# test outlives it.
@pytest.fixture(autouse=True)
def _isolated_db_path(tmp_path_factory, monkeypatch):
    import app.api.dependencies as dependencies
    import app.config as config

    getters = [f for f in vars(dependencies).values() if hasattr(f, "cache_clear")]
    for getter in getters:
        getter.cache_clear()
    monkeypatch.setattr(config, "DB_PATH", str(tmp_path_factory.mktemp("db") / "speaker_memory.db"))
    yield
    for getter in getters:
        getter.cache_clear()


# Audio export encodes into the system's temp folder, and the backend clears
# its own leftovers there at start-up: every test gets a temp folder of its own,
# so no test touches the exports of a backend running on this machine.
@pytest.fixture(autouse=True)
def _isolated_export_temp_dir(tmp_path_factory, monkeypatch):
    from app.services import audio_export

    temp = str(tmp_path_factory.mktemp("export-temp"))
    monkeypatch.setattr(audio_export, "_temp_dir", lambda: temp)


# The backend's own settings (app_settings) live in DB_PATH too: every test gets
# them on a database of its own.
@pytest.fixture(autouse=True)
def _isolated_app_settings(tmp_path_factory):
    from app.api.dependencies import get_app_settings
    from app.api.main import app
    from app.services.app_settings import AppSettings

    settings = AppSettings(str(tmp_path_factory.mktemp("settings") / "settings.db"))
    app.dependency_overrides[get_app_settings] = lambda: settings
    yield
    app.dependency_overrides.pop(get_app_settings, None)


@pytest.fixture
def broken_diarization_model(tmp_path_factory, monkeypatch):
    """An installation without the diarization model the app ships
    (app/diarization_model.py): its folder is gone."""
    import app.diarization_model as diarization_model
    monkeypatch.setattr(diarization_model, "DIARIZATION_MODEL_DIR", tmp_path_factory.mktemp("no-model") / "gone")
