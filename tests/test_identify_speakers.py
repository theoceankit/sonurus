"""Identify the speakers of a recording transcribed without them: its own text
is aligned again and diarized, no Whisper runs, and the text stays."""
import shutil
import sqlite3
import threading
from unittest.mock import MagicMock, patch

import numpy as np
import pytest
from fastapi.testclient import TestClient

import app.config as config
from app.api.dependencies import get_memory_service, get_storage_service, get_transcription_queue
from app.api.main import app
from app.controllers.transcription_controller import TranscriptionController
from app.models.segment import Segment
from app.models.transcript import Transcript
from app.services import service_factory
from app.services.job_store import JobStore
from app.services.model_service import ALIGNMENT_CATALOG
from app.services.speaker_memory_service import SpeakerMemoryService
from app.services.transcript_storage_service import TranscriptStorageService
from app.services.transcription_job import make_job_runner
from app.services.transcription_queue import TranscriptionQueue
from queue_helpers import Runner

ANNA = "00000000-0000-4000-8000-000000000001"
E_ANNA, E_NEW = np.eye(3)[0], np.eye(3)[1]

# The recording's text, edited by the user after it was transcribed.
STORED = [Segment(0.0, 2.0, "Hello, I am Anna. Hi Anna.", "UNKNOWN", unassigned=True),
          Segment(4.0, 5.0, "Edited by hand, 2026.", "UNKNOWN", unassigned=True)]


def _aligned():
    """What alignment and diarization give back for STORED: the first sentence
    has two speakers."""
    words = [{"word": w, "start": i * 0.6, "end": i * 0.6 + 0.55, "speaker": spk}
             for i, (w, spk) in enumerate([("Hello,", "SPEAKER_00"), ("I", "SPEAKER_00"), ("am", "SPEAKER_00"),
                                           ("Anna.", "SPEAKER_00"), ("Hi", "SPEAKER_01"), ("Anna.", "SPEAKER_01")])]
    return {"language": "en", "segments": [
        {"start": 0.0, "end": 3.6, "text": "Hello, I am Anna. Hi Anna.", "words": words, "speaker": "SPEAKER_00"},
        {"start": 4.0, "end": 5.0, "text": "Edited by hand, 2026.", "speaker": "SPEAKER_01",
         "words": [{"word": "Edited", "start": 4.0, "end": 4.3, "speaker": "SPEAKER_01"}]},
    ]}


def _analysis():
    return {"result": _aligned(), "voices": {"SPEAKER_00": E_ANNA, "SPEAKER_01": E_NEW},
            "turns": [{"start": 0.0, "end": 2.3, "speaker": "SPEAKER_00", "embedding": E_ANNA},
                      {"start": 2.3, "end": 5.0, "speaker": "SPEAKER_01", "embedding": E_NEW}],
            "diarized": True}


@pytest.fixture
def world(tmp_path):
    db = str(tmp_path / "sonorus.db")
    storage = TranscriptStorageService(db_path=db)
    memory = SpeakerMemoryService(db_path=db)
    memory.update_embedding(ANNA, E_ANNA, 1)
    memory.set_name(ANNA, "Anna")
    memory.save()
    audio = tmp_path / "plain.wav"
    audio.write_bytes(b"RIFF")
    tid = storage.save(Transcript(audio_path=str(audio), language="en", title="Plain", diarized=False,
                                  segments=[Segment(s.start, s.end, s.text, s.speaker_raw, unassigned=True)
                                            for s in STORED]))
    return db, storage, memory, tid, str(audio)


# ── Pipeline ─────────────────────────────────────────────────────────────────

def test_realign_aligns_the_given_text_and_diarizes_without_whisper():
    from app.services import transcription_service as module
    service = module.TranscriptionService.__new__(module.TranscriptionService)
    service.device, service.models_dir, service.model = "cpu", config.MODELS_DIR, None
    segments = [{"start": s.start, "end": s.end, "text": s.text} for s in STORED]
    with patch.object(module, "whisperx") as whisperx, patch.object(module, "torch"), \
         patch.object(module, "require_alignment"), \
         patch.object(service, "_assign_speakers", side_effect=lambda r, a, **kw: (r, "diarization")) as assign:
        whisperx.load_align_model.return_value = (MagicMock(), {})
        whisperx.align.return_value = {"segments": segments}
        result, _, diarization = service.realign("/a.wav", segments, "en")
    assert whisperx.align.call_args.args[0] == segments
    assert whisperx.load_align_model.call_args.kwargs["model_name"] == ALIGNMENT_CATALOG["en"]["hf_repo"]
    assign.assert_called_once()
    assert result["language"] == "en" and diarization == "diarization"


def test_no_whisper_is_loaded_for_identifying_speakers(tmp_path):
    from app.services import transcription_service as module
    with patch.object(module, "whisperx") as whisperx:
        service = module.TranscriptionService("cpu", config.MODELS_DIR, model_name=None)
    whisperx.load_model.assert_not_called()
    assert service.model is None


def test_analyse_segments_gives_what_analyse_gives():
    transcription, embedding = MagicMock(), MagicMock()
    transcription.realign.return_value = (_aligned(), "audio", "diarization")
    embedding.extract_all.return_value = ({"SPEAKER_00": E_ANNA}, ["turn"])
    steps = []
    controller = TranscriptionController(transcription, embedding, MagicMock())
    analysis = controller.analyse_segments("/a.wav", [{"start": 0, "end": 1, "text": "x"}], "en",
                                           on_progress=steps.append)
    assert transcription.realign.call_args.args == ("/a.wav", [{"start": 0, "end": 1, "text": "x"}], "en")
    assert analysis == {"result": _aligned(), "voices": {"SPEAKER_00": E_ANNA}, "turns": ["turn"], "diarized": True}
    # Aligning and diarizing are reported by the service, as they start.
    assert steps == ["Recognizing voices…"]


def test_the_controller_for_identifying_speakers_loads_no_whisper(tmp_path):
    with patch("app.services.transcription_service.TranscriptionService") as transcription, \
         patch("app.services.embedding_service.EmbeddingService"):
        service_factory.create_controller(db_path=str(tmp_path / "m.db"), whisper_model=None)
    assert transcription.call_args.kwargs["model_name"] is None


# ── The job ──────────────────────────────────────────────────────────────────

def test_the_job_keeps_the_text_and_gives_the_recording_speakers(world):
    db, storage, _, tid, audio = world
    job = JobStore(db).add(audio, "Plain", "", "en", kind="identify_speakers", transcript_id=tid)
    with patch("app.services.transcription_job.require_job_models") as guard, \
         patch("app.services.transcription_job.probe_audio"), \
         patch("app.services.transcription_job.pipeline_process.RUN_PIPELINE_IN_SUBPROCESS", True), \
         patch("app.services.transcription_job.run_pipeline_process", return_value=_analysis()) as pipeline, \
         patch("app.services.transcription_job.ensure_levels"):
        assert make_job_runner(storage, db, lambda: None)(job, lambda step: None, threading.Event()) == tid
    assert guard.call_args.args[1:] == (None, "en", True)
    args = pipeline.call_args.args[0]
    assert args["whisper_model"] is None
    assert args["segments"] == [{"start": s.start, "end": s.end, "text": s.text} for s in STORED]

    loaded = storage.load(tid)
    assert loaded.diarized is True and loaded.title == "Plain"
    # The text is kept word for word; the first sentence is cut where its speaker changes.
    assert " ".join(s.text for s in loaded.segments) == " ".join(s.text for s in STORED)
    assert [s.text for s in loaded.segments] == ["Hello, I am Anna.", "Hi Anna.", "Edited by hand, 2026."]
    assert loaded.segments[0].speaker_resolved == ANNA
    new = loaded.segments[1].speaker_resolved
    assert new not in (None, ANNA) and loaded.segments[2].speaker_resolved == new
    assert all(not s.unassigned for s in loaded.segments)
    assert JobStore(db).get(job["id"]) is None


def test_the_in_process_job_aligns_the_text_without_whisper(world):
    db, storage, _, tid, audio = world
    job = JobStore(db).add(audio, "Plain", "", "en", kind="identify_speakers", transcript_id=tid)
    controller = MagicMock()
    controller.analyse_segments.return_value = _analysis()
    with patch("app.services.transcription_job.require_job_models"), \
         patch("app.services.transcription_job.probe_audio"), \
         patch("app.services.transcription_job.create_controller",
               return_value=(controller, storage)) as create, \
         patch("app.services.transcription_job.ensure_levels"), \
         patch("app.services.transcription_job._release_models"):
        make_job_runner(storage, db, lambda: None)(job, lambda step: None, threading.Event())
    assert create.call_args.kwargs["whisper_model"] is None
    controller.analyse.assert_not_called()
    assert controller.analyse_segments.call_args.args[2] == "en"


# ── API ──────────────────────────────────────────────────────────────────────

def _install(root, repo):
    refs = root / ("models--" + repo.replace("/", "--")) / "refs"
    refs.mkdir(parents=True, exist_ok=True)
    (refs / "main").write_text("abc123")


@pytest.fixture
def api(world, tmp_path):
    db, _, memory, tid, _ = world
    saved = (config.WHISPER_MODELS_DIR, config.ALIGNMENT_MODELS_DIR, config.RECORDINGS_DIR)
    config.WHISPER_MODELS_DIR = tmp_path / "whisper"  # no Whisper model: none is needed
    config.ALIGNMENT_MODELS_DIR = tmp_path / "alignment"
    config.RECORDINGS_DIR = tmp_path / "recordings"
    _install(config.ALIGNMENT_MODELS_DIR, ALIGNMENT_CATALOG["en"]["hf_repo"])
    queue = TranscriptionQueue(JobStore(db_path=db), Runner(), recordings_dir=config.RECORDINGS_DIR)
    queue.pause()
    app.dependency_overrides[get_transcription_queue] = lambda: queue
    app.dependency_overrides[get_storage_service] = lambda: TranscriptStorageService(db_path=db)
    app.dependency_overrides[get_memory_service] = lambda: memory
    yield TestClient(app), queue, tid, db
    app.dependency_overrides.clear()
    (config.WHISPER_MODELS_DIR, config.ALIGNMENT_MODELS_DIR, config.RECORDINGS_DIR) = saved


def test_identify_speakers_queues_a_job_without_whisper(api):
    client, queue, tid, _ = api
    r = client.post(f"/transcripts/{tid}/identify-speakers")
    assert r.status_code == 200, r.text
    job = r.json()
    assert (job["kind"], job["transcript_id"], job["whisper_model"], job["language"], job["diarize"]) == \
        ("identify_speakers", tid, "", "en", True)
    assert client.post(f"/transcripts/{tid}/identify-speakers").json()["code"] == "transcript_busy"
    # Nothing to choose for it, and a failed one is retried without Whisper.
    r = client.patch(f"/queue/jobs/{job['id']}", json={"whisper_model": "small"})
    assert r.status_code == 400 and r.json()["code"] == "job_settings_fixed"
    queue._store.update(job["id"], status="failed", error="boom")
    assert client.post(f"/queue/jobs/{job['id']}/retry").status_code == 200


def test_identify_speakers_needs_the_diarization_and_alignment_models(api, monkeypatch):
    import app.diarization_model as diarization_model
    client, _, tid, _ = api
    shipped = diarization_model.DIARIZATION_MODEL_DIR
    monkeypatch.setattr(diarization_model, "DIARIZATION_MODEL_DIR", shipped / "gone")
    r = client.post(f"/transcripts/{tid}/identify-speakers")
    assert r.status_code == 400 and r.json()["code"] == "diarization_model_missing"
    monkeypatch.setattr(diarization_model, "DIARIZATION_MODEL_DIR", shipped)
    shutil.rmtree(config.ALIGNMENT_MODELS_DIR)
    r = client.post(f"/transcripts/{tid}/identify-speakers")
    assert r.status_code == 400 and r.json()["code"] == "alignment_model_missing"


def test_identify_speakers_only_for_a_recording_with_speech_and_without_speakers(api, tmp_path):
    client, _, _, db = api
    storage = TranscriptStorageService(db_path=db)
    diarized = storage.save(Transcript(audio_path=str(tmp_path / "plain.wav"), language="en",
                                       segments=[Segment(0, 1, "Hi", "SPEAKER_00")]))
    silent = storage.save(Transcript(audio_path=str(tmp_path / "plain.wav"), language="en", diarized=False))
    r = client.post(f"/transcripts/{diarized}/identify-speakers")
    assert r.status_code == 409 and r.json()["code"] == "transcript_already_diarized"
    r = client.post(f"/transcripts/{silent}/identify-speakers")
    assert r.status_code == 409 and r.json()["code"] == "transcript_without_language"
    assert client.post("/transcripts/999/identify-speakers").status_code == 404


def test_diarization_loads_its_module_itself_when_no_whisper_was_loaded():
    """whisperx imports its diarize module only when Whisper loads: without
    Whisper, whisperx.diarize is no attribute of the package until imported."""
    import types
    from app.services import transcription_service as module
    service = module.TranscriptionService.__new__(module.TranscriptionService)
    service.device, service.models_dir, service.model = "cpu", config.MODELS_DIR, None
    pipeline = MagicMock()
    bare = types.SimpleNamespace(assign_word_speakers=lambda regular, result: result)

    def import_module(name):
        # What importing a submodule does: it becomes an attribute of its package.
        assert name == "whisperx.diarize"
        bare.diarize = types.SimpleNamespace(DiarizationPipeline=pipeline)
        return bare.diarize

    with patch.object(module, "whisperx", bare), \
         patch.object(module, "importlib", types.SimpleNamespace(import_module=import_module), create=True), \
         patch.object(module, "diarize", return_value=(MagicMock(), "exclusive")), \
         patch.object(module, "assign_gap_sentences", return_value=0):
        _, diarization = service._assign_speakers({"segments": []}, "audio")
    pipeline.assert_called_once()
    assert diarization == "exclusive"


def test_identify_speakers_of_several_queues_them_in_the_order_given(api, tmp_path):
    client, queue, tid, db = api
    storage = TranscriptStorageService(db_path=db)
    audio = tmp_path / "second.wav"
    audio.write_bytes(b"RIFF")
    second = storage.save(Transcript(audio_path=str(audio), language="en", title="Second", diarized=False,
                                     segments=[Segment(0, 1, "Hi", "SPEAKER_00", unassigned=True)]))
    r = client.post("/transcripts/identify-speakers", json={"ids": [second, tid]})
    assert r.status_code == 200, r.text
    assert [(j["transcript_id"], j["kind"], j["whisper_model"], j["language"]) for j in r.json()] == \
        [(second, "identify_speakers", "", "en"), (tid, "identify_speakers", "", "en")]
    assert [j["transcript_id"] for j in queue._store.list()] == [second, tid]


def test_identify_speakers_of_several_is_all_or_none(api, tmp_path):
    client, queue, tid, db = api
    storage = TranscriptStorageService(db_path=db)
    diarized = storage.save(Transcript(audio_path=str(tmp_path / "plain.wav"), language="en", title="Done",
                                       segments=[Segment(0, 1, "Hi", "SPEAKER_00")]))
    silent = storage.save(Transcript(audio_path=str(tmp_path / "plain.wav"), language="en", title="Quiet",
                                     diarized=False))
    russian = storage.save(Transcript(audio_path=str(tmp_path / "plain.wav"), language="ru", title="Russian",
                                      diarized=False, segments=[Segment(0, 1, "Привет", "SPEAKER_00", unassigned=True)]))
    for ids, status, code, title in (([tid, diarized], 409, "transcript_already_diarized", "Done"),
                                     ([tid, silent], 409, "transcript_without_language", "Quiet")):
        r = client.post("/transcripts/identify-speakers", json={"ids": ids})
        assert (r.status_code, r.json()["code"]) == (status, code) and f'"{title}"' in r.json()["detail"]
    # Each language needs its alignment model.
    r = client.post("/transcripts/identify-speakers", json={"ids": [tid, russian]})
    assert r.status_code == 400 and r.json()["code"] == "alignment_model_missing"
    assert client.post("/transcripts/identify-speakers", json={"ids": [tid, 999]}).status_code == 404
    assert queue._store.list() == []
