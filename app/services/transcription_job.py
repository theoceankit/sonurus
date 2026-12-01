"""Runs one queued transcription job: the pipeline (in a child process in
production), then saving the transcript and committing speakers here."""
import os

import app.config as config
from app.logger import get_logger
from app.services import pipeline_process
from app.services.audio_probe import probe_audio
from app.controllers.transcription_controller import build_transcript
from app.services.commit_service import CommitService
from app.services.model_service import ModelService, require_job_models
from app.services.pipeline_process import PipelineCancelled, run_pipeline_process
from app.services.service_factory import create_controller
from app.services.speaker_memory_service import SpeakerMemoryService
from app.services.transcript_storage_service import TranscriptStorageService
from app.services.waveform import ensure_levels
from app.warnings import suppress_ml_noise

log = get_logger("TranscriptionJob")

_VERBOSE = os.getenv("VERBOSE", "false").lower() == "true"


def _release_models(controller) -> None:
    """Drop model references and return cached GPU memory to the driver.

    Only matters in-process (tests): a child process frees everything on
    exit. Runs after every in-process pipeline — success, error or cancel.
    """
    if controller is not None:
        controller.transcription_service.model = None
        if controller.embedding_service is not None:
            controller.embedding_service.inference = None
    import gc
    gc.collect()
    import torch
    torch.cuda.empty_cache()


def make_job_runner(storage: TranscriptStorageService, memory_db_path: str, on_saved, device=None):
    """Return run_job(job, on_progress, cancel_event) -> transcript id for
    TranscriptionQueue. Saving the transcript removes the job from the queue
    in the same transaction. on_saved() runs after a transcript is saved (the
    API reloads its cached speaker memory); a failure there is only logged.
    device() is asked when each job starts ("cuda" or "cpu"; the user may
    change it between jobs, never for a running one); without it, the device
    PyTorch found."""
    if device is None:
        device = lambda: config.DEVICE

    def run_job(job: dict, on_progress, cancel_event) -> int:
        # Before any ML import or child process: a job never runs with (and so
        # never downloads) a model that is not installed.
        require_job_models(
            ModelService(config.WHISPER_MODELS_DIR, config.HF_MODELS_DIR, config.ALIGNMENT_MODELS_DIR),
            job["whisper_model"], job["language"], job["diarize"],
        )
        # A file that cannot be read fails now, not after the models loaded.
        probe_audio(job["audio_path"])
        job_device = device()
        log.info(f"Job {job['id']} runs on {job_device}")
        on_progress("Loading models…")
        if pipeline_process.RUN_PIPELINE_IN_SUBPROCESS:
            analysis = run_pipeline_process(
                {"audio_path": job["audio_path"], "whisper_model": job["whisper_model"],
                 "language": job["language"], "diarize": job["diarize"], "db_path": memory_db_path,
                 "device": job_device},
                on_progress, cancel_event,
            )
            job_storage = storage
        else:
            if not _VERBOSE:
                suppress_ml_noise("thread")
            controller = None
            try:
                controller, job_storage = create_controller(device=job_device, whisper_model=job["whisper_model"],
                                                            diarize=job["diarize"])
                analysis = controller.analyse(job["audio_path"], on_progress=on_progress,
                                              language=job["language"], diarize=job["diarize"])
            finally:
                _release_models(controller)

        if cancel_event.is_set():
            raise PipelineCancelled()

        # Speakers are resolved against memory as it is now, not as it was when
        # the job started: the user may have named, created, merged or deleted
        # speakers, and earlier jobs recomputed profiles, while this one ran.
        on_progress("Building transcript…")
        memory = SpeakerMemoryService(db_path=memory_db_path)
        transcript = build_transcript(analysis, memory, job["audio_path"])
        transcript.title = job["title"]
        # The player's waveform is ready when the recording is first opened.
        # Worked out before saving: it takes seconds on a long recording, and
        # only quick steps should follow the save.
        try:
            ensure_levels(job["audio_path"], config.RECORDINGS_DIR)
        except Exception as exc:
            log.warning(f"Waveform failed for job {job['id']}: {exc}")
        on_progress("Saving to database…")
        # The job leaves the queue in the same transaction: a backend that
        # stops from here on does not run it again.
        job_storage.save(transcript, job_id=job["id"])
        # The transcript exists from here on: nothing after the save may fail
        # the job, or a retry would save it twice.
        try:
            CommitService(memory, job_storage).commit_recognized_speakers(transcript)
        except Exception as exc:
            log.error(f"Speaker commit failed for transcript {transcript.db_id}: {exc}")
        try:
            on_saved()
        except Exception as exc:
            log.error(f"Reloading speaker memory failed after transcript {transcript.db_id}: {exc}")
        return transcript.db_id

    return run_job
