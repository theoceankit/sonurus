import importlib

import whisperx
import torch
from pathlib import Path

import app.config as config
from app.config import MODELS_DIR, WHISPER_MODEL, WHISPER_BATCH_SIZE, WHISPER_COMPUTE_TYPE_CPU
from app.diarization_model import diarization_model_dir
# The two errors are imported from here by the queue and the pipeline child.
from app.services.model_service import (  # noqa: F401
    ALIGNMENT_CATALOG, AlignmentModelMissingError, LanguageNotSupportedError, ModelService, require_alignment,
)
from app.services import job_steps, language_detection, no_speech, whisper_progress
from app.services.audio_probe import AudioUnreadableError
from app.services.diarization import diarize
from app.services.transcript_builder import assign_gap_sentences
from app.logger import get_logger

log = get_logger("TranscriptionService")


class TranscriptionService:
    def __init__(self, device: str, models_dir: Path = MODELS_DIR, model_name: str | None = WHISPER_MODEL):
        """model_name None: no Whisper is loaded, for realign() only."""
        self.device = device
        self.models_dir = models_dir
        self.model = None
        if model_name is None:
            return

        log.info(f"Loading WhisperX model (device={device})...")
        compute_type = config.WHISPER_COMPUTE_TYPE_CUDA if device == "cuda" else WHISPER_COMPUTE_TYPE_CPU
        try:
            self.model = whisperx.load_model(
                model_name,
                device,
                compute_type=compute_type,
                download_root=str(models_dir / "whisper"),
            )
        except (OSError, RuntimeError) as exc:
            raise RuntimeError(f"Failed to load Whisper model: {exc}") from exc
        # Auto-detect the language from the speech VAD finds in transcribe(),
        # not from the first 30 s of the file.
        self.language = language_detection.install(self.model)
        # A detected language that cannot be aligned fails the job right
        # there, before the whole recording is transcribed.
        self.language.on_detected = self._require_alignment
        # Chunks Whisper judges to hold no speech (ring tones, music) are
        # dropped before alignment, with the text it made up for them.
        self.no_speech = no_speech.install(self.model)
        # Each chunk's text as it is decoded, for the progress of the job.
        self.chunks = whisper_progress.install(self.model, self.no_speech)

    def transcribe(self, audio_path: str, language: str | None = None, diarize_speakers: bool = True,
                   on_step=None, on_share=None, on_text=None):
        """(aligned result, audio, exclusive diarization). Without diarize_speakers
        nothing of the diarization model is loaded and the diarization is None.

        Progress, all optional: on_step(text) as alignment and diarization
        start (job_steps), on_share(0…1) within Whisper, alignment and
        diarization, on_text([{start, end, text}]) with each chunk Whisper
        decodes that the transcript will keep."""
        log.info(f"Loading audio: {audio_path}")
        try:
            audio = whisperx.load_audio(audio_path)
        except RuntimeError as exc:
            # whisperx runs ffmpeg: the file is damaged past the start the
            # job's probe read.
            raise AudioUnreadableError(str(exc)) from exc

        log.info("Transcribing...")
        self.no_speech.reset()
        self.chunks.listen(on_share=on_share, on_text=on_text)
        try:
            result = self.model.transcribe(audio, batch_size=WHISPER_BATCH_SIZE, language=language or None)
        finally:
            self.chunks.listen()
        # A chunk Whisper heard no words in comes back with empty text; it
        # would become an empty segment of up to 30 s with a speaker.
        result["segments"] = [s for s in self.no_speech.filter(result["segments"]) if s.get("text", "").strip()]
        detected_lang = result.get("language")

        if not result["segments"]:
            # No speech: nothing to align or diarize, and the language is only
            # a guess. An empty transcript, without loading either model.
            log.info("No speech — alignment and diarization skipped")
            return {"segments": [], "word_segments": [], "language": detected_lang}, audio, None

        # The detected language was checked when it was detected; _align()
        # checks an explicit one.
        _report(on_step, job_steps.ALIGNING)
        result = self._align(result["segments"], detected_lang, audio, on_share=on_share)

        diarization = None
        if diarize_speakers:
            _report(on_step, job_steps.IDENTIFYING)
            result, diarization = self._assign_speakers(result, audio, on_share=on_share)

        # align() and assign_word_speakers() drop the language — keep the one
        # Whisper detected (or was given) for the transcript.
        result["language"] = detected_lang
        log.info(f"Done — {len(result['segments'])} segments")
        return result, audio, diarization

    def realign(self, audio_path: str, segments: list[dict], language: str, on_step=None, on_share=None):
        """(aligned result with speakers, audio, exclusive diarization) for a
        finished recording's own segments ({start, end, text}): aligned again
        in its language, without Whisper, then diarized. The text stays as it
        is; a segment may be cut where its speaker changes later on. Progress as
        in transcribe()."""
        log.info(f"Loading audio: {audio_path}")
        try:
            audio = whisperx.load_audio(audio_path)
        except RuntimeError as exc:
            raise AudioUnreadableError(str(exc)) from exc
        if not segments:
            return {"segments": [], "word_segments": [], "language": language}, audio, None
        _report(on_step, job_steps.ALIGNING)
        result = self._align(segments, language, audio, on_share=on_share)
        _report(on_step, job_steps.IDENTIFYING)
        result, diarization = self._assign_speakers(result, audio, on_share=on_share)
        result["language"] = language
        log.info(f"Realigned — {len(result['segments'])} segments")
        return result, audio, diarization

    def _align(self, segments: list[dict], language: str, audio, on_share=None) -> dict:
        """Word timings for segments ({start, end, text}) in language."""
        # The same check as Settings and the pre-flight, so an interrupted
        # download (refs/main already written) counts as missing, and never
        # WhisperX's "No default align-model" ValueError.
        self._require_alignment(language)
        align_repo = ALIGNMENT_CATALOG[language]["hf_repo"]
        log.info(f"Aligning (language={language})...")
        # The catalog's repo, from the models folder only: WhisperX's own default
        # for en, fr, de, es and it is a torchaudio bundle that torch.hub would
        # download here, in the middle of the job.
        align_model, metadata = whisperx.load_align_model(
            language_code=language,
            device=self.device,
            model_name=align_repo,
            model_dir=str(self.models_dir / "alignment"),
            model_cache_only=True,
        )
        torch.cuda.empty_cache()
        progress = {"progress_callback": lambda percent: on_share(percent / 100)} if on_share else {}
        result = whisperx.align(segments, align_model, metadata, audio, self.device, **progress)
        # Free the temporary GPU model immediately — align_model is PyTorch-based
        # and holds VRAM. Without explicit deletion here, Python's GC may delay
        # collection until the next cycle, leaving VRAM occupied when the
        # diarization model or the next pipeline run loads.
        del align_model
        import gc
        gc.collect()
        torch.cuda.empty_cache()
        return result

    def _require_alignment(self, language: str) -> None:
        """LanguageNotSupportedError / AlignmentModelMissingError unless the
        language's alignment model is installed."""
        models = ModelService(self.models_dir / "whisper", alignment_models_dir=self.models_dir / "alignment")
        require_alignment(models, language)

    def _assign_speakers(self, result: dict, audio, on_share=None):
        """Diarizes the audio and gives the aligned result its speakers."""
        log.info("Diarizing...")
        # whisperx imports its diarize module only when Whisper loads, and a
        # recording whose speakers are identified loads none.
        importlib.import_module("whisperx.diarize")
        # The app's own copy, loaded from its folder: nothing is downloaded.
        diarize_model = whisperx.diarize.DiarizationPipeline(
            model_name=str(diarization_model_dir()),
            device=self.device,
        )

        # Segments take their speaker from the regular diarization (the
        # exclusive one made no difference there); the voice embeddings are
        # cut from the exclusive one, where a turn holds one voice, without
        # another person's overlapped speech.
        regular, diarization = diarize(diarize_model, audio, on_share=on_share)

        result = whisperx.assign_word_speakers(regular, result)
        # A sentence that overlaps no turn goes to the nearest one close by
        # instead of becoming Unassigned.
        filled = assign_gap_sentences(result, regular[["start", "end", "speaker"]].itertuples(index=False))
        if filled:
            log.info(f"{filled} sentences between turns given to the nearest turn")
        return result, diarization


def _report(on_step, step: str) -> None:
    if on_step is not None:
        on_step(step)
