"""A job never downloads models: its Whisper model, the diarization model and
the alignment model of its explicit language must be installed before it
starts (structured failure otherwise), and the pipeline child loads models
from the local cache only (HF_HUB_OFFLINE)."""
import os
import threading
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

import app.diarization_model as diarization_model

from app.services.model_service import (
    ALIGNMENT_CATALOG, WHISPER_CATALOG, AlignmentModelMissingError,
    ModelNotInstalledError, ModelService, require_job_models,
)
from app.services.pipeline_process import _pipeline_worker
from app.services.transcription_job import make_job_runner
from queue_helpers import wait_for
from test_transcription_queue import _add, env, titles  # noqa: F401  (env is a fixture)


def _install(root: Path, repo: str) -> None:
    refs = root / ("models--" + repo.replace("/", "--")) / "refs"
    refs.mkdir(parents=True, exist_ok=True)
    (refs / "main").write_text("abc123")


@pytest.fixture
def models(tmp_path, monkeypatch):
    """install("diarize") puts the files of the model the app ships in place:
    without it the installation is a broken one."""
    service = ModelService(tmp_path / "whisper", tmp_path / "alignment")
    model_dir = tmp_path / "diarization-model"
    monkeypatch.setattr(diarization_model, "DIARIZATION_MODEL_DIR", model_dir)

    def install(*ids):
        for model_id in ids:
            if model_id == "diarize":
                for name in diarization_model.PIPELINE_FILES:
                    (model_dir / name).parent.mkdir(parents=True, exist_ok=True)
                    (model_dir / name).write_bytes(b"")
            elif model_id in ALIGNMENT_CATALOG:
                _install(tmp_path / "alignment", ALIGNMENT_CATALOG[model_id]["hf_repo"])
            else:
                _install(tmp_path / "whisper", WHISPER_CATALOG[model_id]["hf_repo"])
    return service, install


# ── require_job_models ─────────────────────────────────────────────────────────

def test_a_missing_whisper_model_is_reported_first(models):
    service, install = models
    with pytest.raises(ModelNotInstalledError) as exc:
        require_job_models(service, "small")
    assert (exc.value.code, exc.value.model_id) == ("whisper_model_missing", "small")
    assert str(exc.value) == 'Whisper model "small" is not installed. Download it in Settings.'


def test_a_missing_diarization_model(models):
    service, install = models
    install("small")
    with pytest.raises(ModelNotInstalledError) as exc:
        require_job_models(service, "small")
    assert (exc.value.code, exc.value.model_id) == ("diarization_model_missing", "diarize")
    assert str(exc.value) == "The speaker diarization model is missing from this installation. Reinstall Sonorus."


def test_all_models_installed(models):
    service, install = models
    install("small", "diarize")
    require_job_models(service, "small")


def test_a_missing_alignment_model_of_the_job_language(models):
    service, install = models
    install("small", "diarize")
    with pytest.raises(AlignmentModelMissingError) as exc:
        require_job_models(service, "small", "ru")
    assert exc.value.language == "ru"


def test_the_whisper_and_diarization_models_are_reported_before_alignment(models):
    service, install = models
    install("small")
    with pytest.raises(ModelNotInstalledError) as exc:
        require_job_models(service, "small", "ru")
    assert exc.value.code == "diarization_model_missing"


@pytest.mark.parametrize("language", ["en", "fr", "de", "es", "it"])
def test_former_torchaudio_languages_need_their_catalog_model(models, language):
    service, install = models
    install("small", "diarize")
    with pytest.raises(AlignmentModelMissingError):
        require_job_models(service, "small", language)


def test_an_installed_alignment_model(models):
    service, install = models
    install("small", "diarize", "ru")
    require_job_models(service, "small", "ru")


def test_the_error_is_the_one_the_pipeline_raises():
    from app.services.transcription_service import AlignmentModelMissingError as FromService
    assert FromService is AlignmentModelMissingError


# ── run_job checks before the pipeline ─────────────────────────────────────────

JOB = {"id": "j1", "audio_path": "/rec/a.wav", "title": "Sync", "whisper_model": "small", "language": None, "diarize": True}


def test_run_job_checks_the_models_before_the_pipeline(tmp_path):
    run = make_job_runner(storage=MagicMock(), memory_db_path=str(tmp_path / "m.db"), on_saved=lambda: None)
    error = ModelNotInstalledError("whisper_model_missing", "small")
    with patch("app.services.transcription_job.require_job_models", side_effect=error) as check, \
         patch("app.services.transcription_job.create_controller") as create, \
         patch("app.services.transcription_job.run_pipeline_process") as child:
        with pytest.raises(ModelNotInstalledError):
            run(JOB, lambda step: None, threading.Event())
    assert check.call_args.args[1:] == ("small", None, True)
    create.assert_not_called()
    child.assert_not_called()


def test_run_job_fails_on_the_alignment_model_before_the_pipeline(tmp_path, models):
    # The queue turns AlignmentModelMissingError into alignment_model_missing
    # (test_transcription_queue); here it comes before any transcription.
    service, install = models
    install("small", "diarize")
    run = make_job_runner(storage=MagicMock(), memory_db_path=str(tmp_path / "m.db"), on_saved=lambda: None)
    with patch("app.services.transcription_job.ModelService", return_value=service), \
         patch("app.services.transcription_job.create_controller") as create, \
         patch("app.services.transcription_job.run_pipeline_process") as child:
        with pytest.raises(AlignmentModelMissingError) as exc:
            run({**JOB, "language": "ru"}, lambda step: None, threading.Event())
    assert exc.value.language == "ru"
    create.assert_not_called()
    child.assert_not_called()


# ── The queue: a structured failure ────────────────────────────────────────────

@pytest.mark.parametrize("code,model_id", [("whisper_model_missing", "small"), ("diarization_model_missing", "diarize")])
def test_a_missing_model_fails_the_job_with_its_code(env, code, model_id):  # noqa: F811
    make, _, runner, recordings = env
    q = make()
    events = []
    q.subscribe(lambda e: events.append(e))
    runner.outcomes["a"] = ModelNotInstalledError(code, model_id)
    _add(q, recordings, "a")
    _add(q, recordings, "b")
    q.start()
    wait_for(lambda: titles(q, "failed") == ["a"] and titles(q) == ["a"])
    job = q.snapshot()["jobs"][0]
    assert (job["status"], job["error_code"], job["error_language"]) == ("failed", code, None)
    assert job["error"] == str(ModelNotInstalledError(code, model_id))
    failed = [e for e in events if e.get("type") == "job_failed"]
    assert failed[0]["error_code"] == code


# ── The pipeline child works offline ───────────────────────────────────────────

def test_the_pipeline_child_loads_models_offline(monkeypatch):
    monkeypatch.setenv("HF_HUB_OFFLINE", "0")   # restored (unset) after the test
    monkeypatch.delenv("HF_HUB_OFFLINE")
    seen = {}

    def create_controller(**kw):
        seen["offline"] = os.environ.get("HF_HUB_OFFLINE")
        raise RuntimeError("stop here")

    class Conn:
        def send(self, msg):
            pass

    with patch("app.services.service_factory.create_controller", side_effect=create_controller):
        _pipeline_worker({"audio_path": "/a.wav", "whisper_model": "small", "language": None, "diarize": True, "db_path": "/m.db"}, Conn())
    assert seen["offline"] == "1"


# ── A language without an alignment model ──────────────────────────────────────

@pytest.mark.parametrize("language", ["bg", "xx"])
def test_a_language_outside_the_alignment_catalog_is_refused(models, language):
    from app.services.model_service import LanguageNotSupportedError
    service, install = models
    install("small", "diarize")
    with pytest.raises(LanguageNotSupportedError) as exc:
        require_job_models(service, "small", language)
    assert exc.value.language == language
    assert f'"{language}"' in str(exc.value)


def test_the_language_is_checked_before_the_models(models):
    # A language no model can help is a wrong request; downloading the models
    # first would not make the job possible.
    from app.services.model_service import LanguageNotSupportedError
    service, _ = models
    with pytest.raises(LanguageNotSupportedError):
        require_job_models(service, "small", "bg")


def test_auto_detect_needs_no_alignment_model_up_front(models):
    service, install = models
    install("small", "diarize")
    require_job_models(service, "small", None)


def test_language_not_supported_is_the_one_the_pipeline_raises():
    from app.services.model_service import LanguageNotSupportedError
    from app.services.transcription_service import LanguageNotSupportedError as FromService
    assert FromService is LanguageNotSupportedError


# ── A model outside the Whisper catalog ────────────────────────────────────────

@pytest.mark.parametrize("model_id", ["nonexistent", "en", "diarize"])
def test_a_model_outside_the_whisper_catalog_is_unknown(models, model_id):
    # "en" and "diarize" are models of other catalogs: never a Whisper model.
    from app.services.model_service import WhisperModelUnknownError
    service, install = models
    install("diarize", "en")
    with pytest.raises(WhisperModelUnknownError) as exc:
        require_job_models(service, model_id)
    assert exc.value.model_id == model_id
    assert str(exc.value) == (f'Whisper model "{model_id}" is not available. '
                              "Choose another model in Transcription settings.")


def test_an_unknown_model_is_reported_after_the_language(models):
    from app.services.model_service import LanguageNotSupportedError
    service, _ = models
    with pytest.raises(LanguageNotSupportedError):
        require_job_models(service, "nonexistent", "bg")


def test_a_job_whose_model_left_the_catalog_fails_with_its_code(env, tmp_path):  # noqa: F811
    # The real run_job: a job queued with a model a later version no longer has.
    make, _, _, recordings = env
    from app.services.transcription_queue import TranscriptionQueue
    store = env[1]
    run = make_job_runner(storage=MagicMock(), memory_db_path=str(tmp_path / "m.db"), on_saved=lambda: None)
    q = TranscriptionQueue(store, run, recordings_dir=recordings)
    q.pause()
    q.start_worker()
    try:
        _add(q, recordings, "a", model="large-v0")
        with patch("app.services.transcription_job.create_controller") as create:
            q.start()
            wait_for(lambda: titles(q, "failed") == ["a"])
        create.assert_not_called()
        job = q.snapshot()["jobs"][0]
        assert (job["error_code"], job["error_language"]) == ("whisper_model_unknown", None)
        assert job["error"].startswith('Whisper model "large-v0" is not available.')
    finally:
        q.stop_worker()
