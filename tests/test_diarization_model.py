"""The diarization model is part of the app (app/diarization_model.py): always
installed, never downloaded or deleted, loaded from its own folder."""
from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

import app.diarization_model as diarization_model
from app.api.main import app
from app.api.dependencies import get_memory_service, get_storage_service
from app.diarization_model import DIARIZATION_MODEL_DIR, DiarizationModelMissingError, PIPELINE_FILES
from app.services.model_service import BundledModelError, ModelService
from app.services.transcript_storage_service import TranscriptStorageService
from app.services.speaker_memory_service import SpeakerMemoryService

REPO = Path(__file__).resolve().parent.parent


def make_service(tmp_path: Path) -> ModelService:
    return ModelService(tmp_path / "whisper", tmp_path / "alignment")


@pytest.fixture
def broken_install(tmp_path, monkeypatch):
    """An installation whose model folder is gone."""
    monkeypatch.setattr(diarization_model, "DIARIZATION_MODEL_DIR", tmp_path / "gone")


@pytest.fixture
def client(tmp_path):
    transcript_db = str(tmp_path / "transcripts.db")
    memory_db = str(tmp_path / "memory.db")

    app.dependency_overrides[get_storage_service] = lambda: TranscriptStorageService(db_path=transcript_db)
    app.dependency_overrides[get_memory_service] = lambda: SpeakerMemoryService(db_path=memory_db)

    import app.config as config
    original = config.WHISPER_MODELS_DIR, config.ALIGNMENT_MODELS_DIR
    config.WHISPER_MODELS_DIR = tmp_path / "whisper"
    config.ALIGNMENT_MODELS_DIR = tmp_path / "alignment"

    yield TestClient(app)

    config.WHISPER_MODELS_DIR, config.ALIGNMENT_MODELS_DIR = original
    app.dependency_overrides.clear()


# ---------------------------------------------------------------------------
# The folder
# ---------------------------------------------------------------------------

def test_the_model_lies_in_the_repository_next_to_app():
    assert DIARIZATION_MODEL_DIR == REPO / "models" / "speaker-diarization-community-1"
    for name in PIPELINE_FILES:
        assert (DIARIZATION_MODEL_DIR / name).is_file(), name


def test_the_folder_is_found_with_every_file():
    assert diarization_model.is_present()
    assert diarization_model.diarization_model_dir() == DIARIZATION_MODEL_DIR


def test_a_missing_file_is_a_broken_installation(tmp_path):
    for name in PIPELINE_FILES:
        (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / name).write_bytes(b"x")
    (tmp_path / "plda" / "plda.npz").unlink()
    assert diarization_model.missing_files(tmp_path) == ["plda/plda.npz"]
    with pytest.raises(DiarizationModelMissingError, match="Reinstall Sonorus") as exc:
        diarization_model.diarization_model_dir(tmp_path)
    assert "plda/plda.npz" in str(exc.value)


# ---------------------------------------------------------------------------
# ModelService
# ---------------------------------------------------------------------------

def test_diarize_is_installed_without_any_download(tmp_path):
    assert make_service(tmp_path).is_installed("diarize") is True
    assert not (tmp_path / "hf").exists()


def test_diarize_is_not_installed_in_a_broken_installation(tmp_path, broken_install):
    assert make_service(tmp_path).is_installed("diarize") is False


def test_an_old_downloaded_copy_does_not_count_and_stays(tmp_path, broken_install):
    """A copy the app downloaded before is neither used nor removed."""
    old = tmp_path / "hf" / "models--pyannote--speaker-diarization-community-1"
    (old / "refs").mkdir(parents=True)
    (old / "refs" / "main").write_text("3533c8cf8e369892e6b79ff1bf80f7b0286a54ee")
    assert make_service(tmp_path).is_installed("diarize") is False
    assert old.exists()


def test_the_catalog_lists_diarize_as_bundled(tmp_path):
    rows = {row["id"]: row for row in make_service(tmp_path).list_models()}
    assert rows["diarize"] == {
        "id": "diarize", "installed": True, "bundled": True, "name": "Pyannote Community 1",
        "size": "34 MB", "speed": "—", "kind": "diarization",
    }
    assert rows["small"]["bundled"] is False


def test_downloading_diarize_is_refused(tmp_path):
    with patch("app.services.model_service.huggingface_hub.snapshot_download") as download:
        with pytest.raises(BundledModelError):
            make_service(tmp_path).download_model("diarize")
    download.assert_not_called()


def test_deleting_diarize_is_refused(tmp_path):
    with pytest.raises(BundledModelError):
        make_service(tmp_path).delete_model("diarize")
    assert diarization_model.is_present()


# ---------------------------------------------------------------------------
# /models
# ---------------------------------------------------------------------------

def test_api_lists_diarize_installed_on_a_clean_data_dir(client):
    rows = {row["id"]: row for row in client.get("/models").json()}
    assert rows["diarize"]["installed"] is True
    assert rows["diarize"]["bundled"] is True


def test_api_refuses_to_download_diarize(client):
    r = client.post("/models/diarize/download")
    assert r.status_code == 400
    assert "part of Sonorus" in r.json()["detail"]


def test_api_refuses_to_delete_diarize(client):
    r = client.delete("/models/diarize")
    assert r.status_code == 400
    assert "part of Sonorus" in r.json()["detail"]
    assert diarization_model.is_present()
