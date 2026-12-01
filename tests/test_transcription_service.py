"""TranscriptionService.transcribe() — the result it returns to the pipeline."""

from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import numpy as np
import pytest

from app.services.model_service import ALIGNMENT_CATALOG


def _install_alignment(models_dir, lang):
    hf_repo = ALIGNMENT_CATALOG[lang]["hf_repo"].replace("/", "--")
    refs = models_dir / "alignment" / f"models--{hf_repo}" / "refs"
    refs.mkdir(parents=True)
    (refs / "main").write_text("abc123")


# whisperx.align() and assign_word_speakers() return segments without the
# language; the transcript must still get the language Whisper used.
@pytest.mark.parametrize("requested, used", [(None, "ru"), ("ru", "ru"), ("en", "en")])
def test_transcribe_result_keeps_language(tmp_path, requested, used):
    from app.services.transcription_service import TranscriptionService

    if used in ALIGNMENT_CATALOG:
        _install_alignment(tmp_path, used)

    with patch("app.services.transcription_service.whisperx") as wx:
        model = MagicMock()
        wx.load_model.return_value = model
        model.transcribe.return_value = {"language": used, "segments": [{"start": 0.0, "end": 1.0, "text": "x"}]}
        wx.load_align_model.return_value = (MagicMock(), MagicMock())
        wx.align.return_value = {"segments": [{"start": 0.0, "end": 1.0, "text": "x"}], "word_segments": []}
        wx.load_audio.return_value = np.zeros(16000, dtype="float32")
        wx.assign_word_speakers.side_effect = lambda _diarization, result: {"segments": result["segments"]}

        svc = TranscriptionService(device="cpu", models_dir=tmp_path)
        result, _audio, _diarization = svc.transcribe("/fake/audio.wav", language=requested)

    assert result["language"] == used
    assert result["segments"] == [{"start": 0.0, "end": 1.0, "text": "x"}]


class _Turn:
    def __init__(self, start, end):
        self.start, self.end = start, end


class _Annotation:
    """pyannote Annotation stand-in: itertracks(yield_label=True) → (segment, track, label)."""

    def __init__(self, *turns):
        self._turns = turns

    def itertracks(self, yield_label=False):
        for k, (start, end, speaker) in enumerate(self._turns):
            yield _Turn(start, end), k, speaker


def _rows(df):
    return [(r["start"], r["end"], r["speaker"]) for _, r in df.iterrows()]


# pyannote also returns an exclusive diarization (one speaker at a time). Voice
# embeddings are taken from its turns, so that a turn holds one voice and no
# overlapped speech of another person; segments keep their speaker from the
# regular diarization, where the exclusive one showed no gain.
def test_transcribe_takes_embedding_turns_from_exclusive_diarization(tmp_path):
    from app.services.transcription_service import TranscriptionService

    regular = _Annotation((0.0, 4.0, "SPEAKER_00"), (1.0, 3.5, "SPEAKER_01"))
    exclusive = _Annotation((0.0, 1.0, "SPEAKER_00"), (1.0, 3.5, "SPEAKER_01"), (3.5, 4.0, "SPEAKER_00"))
    seen = {}
    _install_alignment(tmp_path, "en")

    def assign(diarization, result):
        seen["assign"] = _rows(diarization)
        return {"segments": result["segments"]}

    with patch("app.services.transcription_service.whisperx") as wx:
        model = MagicMock()
        wx.load_model.return_value = model
        model.transcribe.return_value = {"language": "en", "segments": [{"start": 0.0, "end": 4.0, "text": "x"}]}
        wx.load_align_model.return_value = (MagicMock(), MagicMock())
        wx.align.return_value = {"segments": [{"start": 0.0, "end": 4.0, "text": "x"}], "word_segments": []}
        wx.load_audio.return_value = np.zeros(16000 * 4, dtype="float32")
        wx.diarize.DiarizationPipeline.return_value.model.return_value = MagicMock(
            speaker_diarization=regular, exclusive_speaker_diarization=exclusive)
        wx.assign_word_speakers.side_effect = assign

        svc = TranscriptionService(device="cpu", models_dir=tmp_path)
        _result, _audio, diarization = svc.transcribe("/fake/audio.wav")

    assert seen["assign"] == [(0.0, 4.0, "SPEAKER_00"), (1.0, 3.5, "SPEAKER_01")]
    assert _rows(diarization) == [(0.0, 1.0, "SPEAKER_00"), (1.0, 3.5, "SPEAKER_01"), (3.5, 4.0, "SPEAKER_00")]


# The alignment model is the catalog's repo, read from the models folder only:
# never WhisperX's default, which for en/fr/de/es/it is a torchaudio bundle
# downloaded through torch.hub.
@pytest.mark.parametrize("language", ["en", "fr", "ru"])
def test_alignment_model_is_the_catalog_repo_from_disk_only(tmp_path, language):
    from app.services.transcription_service import TranscriptionService

    _install_alignment(tmp_path, language)
    with patch("app.services.transcription_service.whisperx") as wx:
        model = MagicMock()
        wx.load_model.return_value = model
        model.transcribe.return_value = {"language": language, "segments": [{"start": 0.0, "end": 1.0, "text": "x"}]}
        wx.load_align_model.return_value = (MagicMock(), MagicMock())
        wx.align.return_value = {"segments": [], "word_segments": []}
        wx.load_audio.return_value = np.zeros(16000, dtype="float32")
        wx.assign_word_speakers.side_effect = lambda _diarization, result: {"segments": result["segments"]}

        TranscriptionService(device="cpu", models_dir=tmp_path).transcribe("/fake/audio.wav", language=language)

    wx.load_align_model.assert_called_once_with(
        language_code=language,
        device="cpu",
        model_name=ALIGNMENT_CATALOG[language]["hf_repo"],
        model_dir=str(tmp_path / "alignment"),
        model_cache_only=True,
    )


@pytest.mark.parametrize("requested", [None, "en"])
def test_english_without_its_alignment_model_fails_before_aligning(tmp_path, requested):
    from app.services.transcription_service import AlignmentModelMissingError, TranscriptionService

    with patch("app.services.transcription_service.whisperx") as wx:
        model = MagicMock()
        wx.load_model.return_value = model
        model.transcribe.return_value = {"language": "en", "segments": [{"start": 0.0, "end": 1.0, "text": "x"}]}
        wx.load_audio.return_value = np.zeros(16000, dtype="float32")

        with pytest.raises(AlignmentModelMissingError) as exc_info:
            TranscriptionService(device="cpu", models_dir=tmp_path).transcribe("/fake/audio.wav", language=requested)

    assert exc_info.value.language == "en"
    wx.load_align_model.assert_not_called()


# A sentence between two turns of the regular diarization gets no speaker from
# assign_word_speakers; transcribe() gives it the turn with the nearest edge.
def test_transcribe_gives_a_gap_sentence_the_nearest_regular_turn(tmp_path):
    from app.services.transcription_service import TranscriptionService

    regular = _Annotation((0.0, 1.0, "SPEAKER_00"), (3.0, 4.0, "SPEAKER_01"))
    # the exclusive diarization is for embeddings only, never for sentences
    exclusive = _Annotation((0.0, 1.0, "SPEAKER_00"), (1.0, 1.2, "SPEAKER_01"), (3.0, 4.0, "SPEAKER_01"))
    segments = [{"start": 0.0, "end": 1.0, "text": "a", "speaker": "SPEAKER_00"},
                {"start": 1.3, "end": 1.8, "text": "b"},
                {"start": 3.0, "end": 4.0, "text": "c", "speaker": "SPEAKER_01"}]
    _install_alignment(tmp_path, "en")

    with patch("app.services.transcription_service.whisperx") as wx:
        model = MagicMock()
        wx.load_model.return_value = model
        model.transcribe.return_value = {"language": "en", "segments": segments}
        wx.load_align_model.return_value = (MagicMock(), MagicMock())
        wx.align.return_value = {"segments": segments, "word_segments": []}
        wx.load_audio.return_value = np.zeros(16000 * 4, dtype="float32")
        wx.diarize.DiarizationPipeline.return_value.model.return_value = MagicMock(
            speaker_diarization=regular, exclusive_speaker_diarization=exclusive)
        wx.assign_word_speakers.side_effect = lambda _diarization, result: {"segments": result["segments"]}

        svc = TranscriptionService(device="cpu", models_dir=tmp_path)
        result, _audio, _diarization = svc.transcribe("/fake/audio.wav")

    assert [s.get("speaker") for s in result["segments"]] == ["SPEAKER_00", "SPEAKER_00", "SPEAKER_01"]


# --- the language Whisper detected, before the whole file is transcribed ------

class _Vad:
    chunks = []

    def __call__(self, _audio):
        return "scores"

    @staticmethod
    def merge_chunks(_scores, _chunk_size, onset=0.5, offset=None):
        return _Vad.chunks


class _Pipeline:
    """FasterWhisperPipeline.transcribe() in its order: VAD, merge_chunks,
    detect_language when no language was given, then the batched ASR of
    every chunk, which returns `segments`."""

    def __init__(self, segments):
        self.vad_model = _Vad()
        self.model = SimpleNamespace(model=SimpleNamespace())  # no_speech wraps model.model
        self.segments = segments
        self.asr_ran = False

    def detect_language(self, _audio):
        return "en"

    def transcribe(self, audio, batch_size=None, language=None):
        self.vad_model.merge_chunks(self.vad_model(audio), 30)
        language = language or self.detect_language(audio)
        self.asr_ran = True
        return {"language": language, "segments": list(self.segments)}


def _service(tmp_path, wx, pipeline, detected):
    """A TranscriptionService on `pipeline` whose detection from speech gives `detected`."""
    from app.services.transcription_service import TranscriptionService

    wx.load_model.return_value = pipeline
    wx.load_audio.return_value = np.zeros(16000 * 60, dtype="float32")
    svc = TranscriptionService(device="cpu", models_dir=tmp_path)
    svc.language._probs = lambda _audio, _window: {detected: 0.95}
    return svc


# A language Whisper knows but the alignment catalog does not (Bulgarian, often
# detected for Russian speech) cannot be aligned: the job is refused as soon as
# the language is detected, not after transcribing the whole recording.
def test_a_detected_language_without_an_alignment_model_is_refused_before_the_asr(tmp_path):
    from app.services.model_service import LanguageNotSupportedError

    _Vad.chunks = [{"start": 0.0, "end": 40.0, "segments": [(0.0, 40.0)]}]
    pipeline = _Pipeline([{"start": 0.0, "end": 1.0, "text": "x"}])
    with patch("app.services.transcription_service.whisperx") as wx:
        svc = _service(tmp_path, wx, pipeline, "bg")
        with pytest.raises(LanguageNotSupportedError) as exc_info:
            svc.transcribe("/fake/audio.wav")

    assert exc_info.value.language == "bg"
    assert not pipeline.asr_ran
    wx.load_align_model.assert_not_called()


def test_a_detected_language_whose_model_is_not_downloaded_is_refused_before_the_asr(tmp_path):
    from app.services.transcription_service import AlignmentModelMissingError

    _Vad.chunks = [{"start": 0.0, "end": 40.0, "segments": [(0.0, 40.0)]}]
    pipeline = _Pipeline([{"start": 0.0, "end": 1.0, "text": "x"}])
    with patch("app.services.transcription_service.whisperx") as wx:
        svc = _service(tmp_path, wx, pipeline, "ru")
        with pytest.raises(AlignmentModelMissingError) as exc_info:
            svc.transcribe("/fake/audio.wav")

    assert exc_info.value.language == "ru"
    assert not pipeline.asr_ran


# Without speech the language is a guess from the first 30 s of the file;
# nothing will be aligned, so it is not refused.
def test_a_recording_without_speech_is_not_refused_for_its_language(tmp_path):
    _Vad.chunks = []
    pipeline = _Pipeline([])
    pipeline.detect_language = lambda _audio: "nn"
    with patch("app.services.transcription_service.whisperx") as wx:
        svc = _service(tmp_path, wx, pipeline, "bg")
        result, _audio, diarization = svc.transcribe("/fake/audio.wav")

    assert pipeline.asr_ran
    assert result["segments"] == []
    assert diarization is None


# --- nothing to align: no segments, or only empty ones -----------------------

@pytest.mark.parametrize("segments", [
    [],
    [{"start": 0.0, "end": 30.0, "text": ""}, {"start": 30.0, "end": 41.0, "text": "   "}],
])
def test_no_speech_skips_alignment_and_diarization(tmp_path, segments):
    from app.services.transcription_service import TranscriptionService

    with patch("app.services.transcription_service.whisperx") as wx:
        model = MagicMock()
        wx.load_model.return_value = model
        model.transcribe.return_value = {"language": "ru", "segments": segments}  # ru not downloaded
        wx.load_audio.return_value = np.zeros(16000, dtype="float32")

        svc = TranscriptionService(device="cpu", models_dir=tmp_path)
        result, _audio, diarization = svc.transcribe("/fake/audio.wav", diarize_speakers=True)

    assert result["segments"] == []
    assert result["language"] == "ru"
    assert diarization is None
    wx.load_align_model.assert_not_called()
    wx.align.assert_not_called()
    wx.diarize.DiarizationPipeline.assert_not_called()


# Whisper may return a chunk with no text; aligned, it became an empty segment
# of up to 30 s with a speaker.
def test_segments_without_text_are_dropped_before_alignment(tmp_path):
    from app.services.transcription_service import TranscriptionService

    _install_alignment(tmp_path, "en")
    speech = {"start": 30.0, "end": 32.0, "text": " Hello."}
    with patch("app.services.transcription_service.whisperx") as wx:
        model = MagicMock()
        wx.load_model.return_value = model
        model.transcribe.return_value = {"language": "en", "segments": [
            {"start": 0.0, "end": 30.0, "text": ""}, speech, {"start": 32.0, "end": 40.0, "text": " \n"}]}
        wx.load_align_model.return_value = (MagicMock(), MagicMock())
        wx.align.side_effect = lambda segments, *_a, **_k: {"segments": segments, "word_segments": []}
        wx.load_audio.return_value = np.zeros(16000, dtype="float32")

        svc = TranscriptionService(device="cpu", models_dir=tmp_path)
        result, _audio, _diarization = svc.transcribe("/fake/audio.wav", diarize_speakers=False)

    assert wx.align.call_args.args[0] == [speech]
    assert result["segments"] == [speech]


def test_a_file_ffmpeg_cannot_decode_is_unreadable(tmp_path):
    # Damaged past the start the job's probe read: whisperx's ffmpeg run fails.
    from app.services.audio_probe import AudioUnreadableError
    from app.services.transcription_service import TranscriptionService

    pipeline = _Pipeline([{"start": 0.0, "end": 1.0, "text": "x"}])
    with patch("app.services.transcription_service.whisperx") as wx:
        wx.load_model.return_value = pipeline
        wx.load_audio.side_effect = RuntimeError("Failed to load audio: Invalid data found when processing input")
        svc = TranscriptionService(device="cpu", models_dir=tmp_path)
        with pytest.raises(AudioUnreadableError) as exc_info:
            svc.transcribe("/fake/audio.wav")

    assert "Invalid data found" in str(exc_info.value)
    assert not pipeline.asr_ran
