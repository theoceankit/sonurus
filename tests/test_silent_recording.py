"""A recording without speech becomes an empty transcript: transcribe()
returns no segments and no diarization (nothing to align or diarize), and the
job saves the transcript instead of failing on the missing diarization."""
import threading
from unittest.mock import MagicMock, patch

import numpy as np
import pytest

from app.controllers.transcription_controller import TranscriptionController
from app.services.speaker_memory_service import SpeakerMemoryService
from app.services.transcript_storage_service import TranscriptStorageService
from app.services.transcription_job import make_job_runner

JOB = {"id": "j1", "audio_path": "/rec/sonorus-import-1.wav", "title": "Muted mic",
       "whisper_model": "small", "language": None, "diarize": True}

SILENT = {"segments": [], "word_segments": [], "language": "en"}


@pytest.fixture(autouse=True)
def models_installed():
    """The pre-run checks pass: no models on disk and no file at the job's path here."""
    with patch("app.services.transcription_job.require_job_models"), \
         patch("app.services.transcription_job.probe_audio"):
        yield


def _controller(db):
    transcription = MagicMock()
    transcription.transcribe.return_value = (SILENT, np.zeros(16000, dtype="float32"), None)
    embedding = MagicMock()
    return TranscriptionController(transcription, embedding, SpeakerMemoryService(db_path=db)), embedding


def test_analyse_without_speech_extracts_no_voices(tmp_path):
    controller, embedding = _controller(str(tmp_path / "sonorus.db"))

    analysis = controller.analyse("/rec/a.wav", diarize=True)

    embedding.extract_all.assert_not_called()
    assert analysis == {"result": SILENT, "voices": {}, "turns": [], "diarized": True}


def test_a_job_without_speech_saves_an_empty_transcript(tmp_path):
    db = str(tmp_path / "sonorus.db")
    controller, _ = _controller(db)
    storage = TranscriptStorageService(db_path=db)
    run = make_job_runner(storage=storage, memory_db_path=db, on_saved=lambda: None)

    with patch("app.services.transcription_job.create_controller", return_value=(controller, storage)), \
         patch("app.services.transcription_job.ensure_levels", create=True), \
         patch("torch.cuda.empty_cache"):
        db_id = run(JOB, lambda step: None, threading.Event())

    transcript = storage.load(db_id)
    assert transcript.segments == []
    assert transcript.language == "en"
