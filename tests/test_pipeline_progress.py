"""The pipeline reports its progress: each step as it starts, how much of a
step is done, and Whisper's text as it comes — from the services through the
controller and the child process to the job's on_progress."""
import threading
from unittest.mock import MagicMock, patch

import numpy as np
import pandas as pd
import pytest

import app.config as config
import pipeline_workers
from app.controllers.transcription_controller import TranscriptionController
from app.services import diarization, job_steps
from app.services.pipeline_process import _ChildProgress, run_pipeline_process


class Reporter:
    """An on_progress with share() and text(), as the queue gives one."""

    def __init__(self):
        self.events = []

    def __call__(self, step):
        self.events.append(("step", step))

    def share(self, value):
        self.events.append(("share", value))

    def text(self, fragments):
        self.events.append(("text", fragments))


# ── Child process ───────────────────────────────────────────────────────────

def test_shares_and_text_of_the_child_reach_the_reporter_in_order():
    reporter = Reporter()
    run_pipeline_process({}, reporter, threading.Event(), worker=pipeline_workers.progress_worker)
    assert reporter.events == [
        ("step", "Transcribing audio…"),
        ("text", [{"start": 0.0, "end": 24.3, "text": "Hello there."}]),
        ("share", 0.5),
        ("share", 1.0),
        ("step", "Aligning words…"),
    ]


def test_a_plain_on_progress_gets_only_the_steps():
    steps = []
    run_pipeline_process({}, steps.append, threading.Event(), worker=pipeline_workers.progress_worker)
    assert steps == ["Transcribing audio…", "Aligning words…"]


def test_the_child_sends_a_share_only_when_it_moved_by_a_percent():
    conn = MagicMock()
    progress = _ChildProgress(conn)
    progress("Aligning words…")
    for value in (0.0, 0.004, 0.009, 0.011, 0.5, 0.505, 1.0):
        progress.share(value)
    sent = [c.args[0][1] for c in conn.send.call_args_list if c.args[0][0] == "share"]
    assert sent == [0.0, 0.011, 0.5, 1.0]


def test_a_new_step_sends_its_first_share_at_once():
    conn = MagicMock()
    progress = _ChildProgress(conn)
    progress.share(0.5)
    progress("Identifying speakers…")
    progress.share(0.002)
    assert [c.args[0] for c in conn.send.call_args_list] == [
        ("share", 0.5), ("progress", "Identifying speakers…"), ("share", 0.002)]


def test_text_goes_to_the_backend_as_it_comes():
    conn = MagicMock()
    _ChildProgress(conn).text([{"start": 1.0, "end": 2.0, "text": "Hi."}])
    conn.send.assert_called_once_with(("text", [{"start": 1.0, "end": 2.0, "text": "Hi."}]))


# ── Controller ──────────────────────────────────────────────────────────────

def test_analyse_reports_its_steps_and_passes_shares_and_text_on():
    transcription, embedding = MagicMock(), MagicMock()
    transcription.transcribe.return_value = ({"segments": []}, "audio", "diarization")
    embedding.extract_all.return_value = ({}, [])
    reporter = Reporter()
    TranscriptionController(transcription, embedding, MagicMock()).analyse("/a.wav", on_progress=reporter)
    kwargs = transcription.transcribe.call_args.kwargs
    assert kwargs["on_share"] == reporter.share and kwargs["on_text"] == reporter.text
    kwargs["on_step"]("Aligning words…")
    assert embedding.extract_all.call_args.kwargs["on_share"] == reporter.share
    assert [e for e in reporter.events if e[0] == "step"] == [
        ("step", job_steps.TRANSCRIBING), ("step", job_steps.RECOGNIZING), ("step", "Aligning words…")]


def test_analyse_with_a_plain_callback_passes_no_shares():
    transcription, embedding = MagicMock(), MagicMock()
    transcription.transcribe.return_value = ({"segments": []}, "audio", None)
    TranscriptionController(transcription, embedding, MagicMock()).analyse("/a.wav", on_progress=lambda s: None)
    kwargs = transcription.transcribe.call_args.kwargs
    assert kwargs["on_share"] is None and kwargs["on_text"] is None


# ── Services ────────────────────────────────────────────────────────────────

def _service():
    from app.services import transcription_service as module
    service = module.TranscriptionService.__new__(module.TranscriptionService)
    service.device, service.models_dir = "cpu", config.MODELS_DIR
    service.model, service.no_speech, service.chunks = MagicMock(), MagicMock(), MagicMock()
    service.model.transcribe.return_value = {"segments": [{"start": 0, "end": 1, "text": "hi"}], "language": "en"}
    service.no_speech.filter.side_effect = lambda segments: segments
    return module, service


def test_transcribe_reports_alignment_and_diarization_as_they_start():
    module, service = _service()
    steps, shares = [], []
    with patch.object(module, "whisperx") as whisperx, patch.object(module, "torch"), \
         patch.object(module, "diarize", return_value=(pd.DataFrame(columns=["start", "end", "speaker"]), "excl")) as run, \
         patch.object(module, "require_alignment"), patch.object(module, "assign_gap_sentences", return_value=0), \
         patch.object(module.importlib, "import_module"):
        whisperx.load_align_model.return_value = (MagicMock(), {})
        whisperx.align.return_value = {"segments": []}
        whisperx.assign_word_speakers.side_effect = lambda d, r: r
        service.transcribe("/a.wav", on_step=steps.append, on_share=shares.append, on_text=print)
    assert steps == [job_steps.ALIGNING, job_steps.IDENTIFYING]
    whisperx.align.call_args.kwargs["progress_callback"](40.0)
    assert shares == [0.4]
    assert run.call_args.kwargs["on_share"] == shares.append
    # Whisper's chunks were listened to while it ran, and no longer after.
    service.chunks.listen.assert_any_call(on_share=shares.append, on_text=print)
    assert service.chunks.listen.call_args_list[-1] == ((), {})


def test_transcribe_without_progress_passes_no_callback_to_alignment():
    module, service = _service()
    with patch.object(module, "whisperx") as whisperx, patch.object(module, "torch"), \
         patch.object(module, "require_alignment"):
        whisperx.load_align_model.return_value = (MagicMock(), {})
        whisperx.align.return_value = {"segments": []}
        service.transcribe("/a.wav", diarize_speakers=False)
    assert "progress_callback" not in whisperx.align.call_args.kwargs


def test_the_diarization_hook_maps_both_steps_onto_one_share():
    shares = []
    hook = diarization.progress_hook(shares.append)
    hook("segmentation", None, total=10, completed=5)
    hook("segmentation", None, total=10, completed=10)
    hook("embeddings", None, total=4, completed=0)     # same as before: not sent
    hook("embeddings", None, total=4, completed=2)
    hook("embeddings", None, total=None, completed=None)
    # Segmentation is quick: a tenth of the whole; the speakers' embeddings the rest.
    assert shares == pytest.approx([0.05, 0.1, 0.545])


def test_diarize_hands_the_hook_to_pyannote_only_when_asked():
    model = MagicMock()
    empty = MagicMock()
    empty.itertracks.return_value = []
    model.model.return_value = MagicMock(speaker_diarization=empty, exclusive_speaker_diarization=empty)
    with patch.object(diarization, "torch"):
        diarization.diarize(model, np.zeros(16))
        assert "hook" not in model.model.call_args.kwargs
        diarization.diarize(model, np.zeros(16), on_share=print)
        assert callable(model.model.call_args.kwargs["hook"])


def test_voices_report_the_share_of_turns_done():
    from app.services.embedding_service import EmbeddingService
    svc = EmbeddingService.__new__(EmbeddingService)
    svc.min_duration = 0.5
    svc._get_embedding = lambda audio, start, end: np.array([1.0, 0.0, 0.0])
    turns = pd.DataFrame([(0.0, 1.0, "A"), (1.0, 2.0, "B"), (2.0, 3.0, "A"), (3.0, 4.0, "B")],
                         columns=["start", "end", "speaker"])
    shares = []
    svc._extract_segments(np.zeros(16000 * 4), turns, on_share=shares.append)
    assert shares == [0.0, 0.25, 0.5, 0.75]
