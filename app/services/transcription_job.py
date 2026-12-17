"""Runs one queued transcription job: the pipeline (in a child process in
production), then saving the transcript and committing speakers here.

A job over a finished recording (kind transcribe_again or identify_speakers)
replaces that recording's segments instead of saving a new one."""
import os
import threading

import app.config as config
from app.logger import get_logger
from app.services import job_steps, pipeline_process
from app.services.audio_probe import probe_audio
from app.controllers.transcription_controller import build_transcript
from app.services.commit_service import CommitService
from app.services.model_service import ModelService, require_job_models
from app.services.pipeline_process import PipelineCancelled, run_pipeline_process
from app.services.service_factory import create_controller
from app.services.speaker_memory_service import SpeakerMemoryService
from app.services.transcript_storage_service import TranscriptStorageService
from app.services.transcript_text import effective_speaker
from app.services.audio_store import discard_levels
from app.services.waveform import WINDOWS_PER_SECOND, ensure_levels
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


class _Levels(threading.Thread):
    """The player's waveform of the job's audio, worked out while the job runs:
    the player shows it filling up as the job goes (GET /queue/jobs/{id}/waveform),
    and it is ready when the recording is first opened."""

    def __init__(self, job: dict):
        super().__init__(daemon=True, name=f"levels-{job['id']}")
        self.job = job
        self.seconds: float | None = None

    def run(self) -> None:
        audio_path = self.job["audio_path"]
        try:
            self.seconds = len(ensure_levels(audio_path, config.RECORDINGS_DIR)) / WINDOWS_PER_SECOND
        except Exception as exc:
            log.warning(f"Waveform failed for job {self.job['id']}: {exc}")
        # The job was deleted with its audio meanwhile: no levels of nothing.
        if not os.path.isfile(audio_path):
            discard_levels(audio_path)


def _events_of(db_path: str):
    """event_for() of a database: the snapshot of the calendar event a live
    recording overlaps most (EventLinkService.snapshot_for)."""
    def event_for(started_at, ended_at):
        from app.services.calendar_service import CalendarService
        from app.services.event_link_service import EventLinkService
        links = EventLinkService(TranscriptStorageService(db_path=db_path),
                                 CalendarService(db_path=db_path, files_dir=config.CALENDARS_DIR))
        return links.snapshot_for(started_at, ended_at)
    return event_for


def make_job_runner(storage: TranscriptStorageService, memory_db_path: str, on_saved, device=None, event_for=None):
    """Return run_job(job, on_progress, cancel_event) -> transcript id for
    TranscriptionQueue. on_progress(step) gets each step (job_steps); it may
    also have share(), text() (see TranscriptionController.analyse) and
    meta(**fields), told the job's device and the length of its audio. Saving the transcript removes the job from the queue
    in the same transaction. on_saved() runs after a transcript is saved (the
    API reloads its cached speaker memory); a failure there is only logged.
    device() is asked when each job starts ("cuda" or "cpu"; the user may
    change it between jobs, never for a running one); without it, the device
    PyTorch found. event_for(started_at, ended_at) gives the calendar event a
    new live recording is linked to as it is saved (None: none); by default
    the one of the cached events of memory_db_path's database that it
    overlaps most. A failure there saves the recording without a link."""
    if device is None:
        device = lambda: config.DEVICE
    if event_for is None:
        event_for = _events_of(memory_db_path)

    def event_of(job: dict) -> dict | None:
        if not job.get("started_at"):
            return None
        try:
            return event_for(job.get("started_at"), job.get("ended_at"))
        except Exception as exc:
            log.error(f"Looking up the calendar event of job {job['id']} failed: {exc}")
            return None

    def run_job(job: dict, on_progress, cancel_event) -> int:
        kind = job.get("kind", "transcribe")
        transcript_id = job.get("transcript_id")
        # Identifying the speakers of a finished recording runs no Whisper: it
        # aligns the recording's own text again.
        whisper_model = None if kind == "identify_speakers" else job["whisper_model"]
        # Before any ML import or child process: a job never runs with (and so
        # never downloads) a model that is not installed.
        require_job_models(
            ModelService(config.WHISPER_MODELS_DIR, config.ALIGNMENT_MODELS_DIR),
            whisper_model, job["language"], job["diarize"],
        )
        # A file that cannot be read fails now, not after the models loaded.
        probe_audio(job["audio_path"])
        # The text to align: read once, as the job starts. The recording's text
        # and speakers cannot be changed while it has a job (the API refuses).
        segments = None
        if kind == "identify_speakers":
            segments = [{"start": s.start, "end": s.end, "text": s.text}
                        for s in storage.load(transcript_id, with_embeddings=False).segments if s.text.strip()]
        job_device = device()
        log.info(f"Job {job['id']} ({kind}) runs on {job_device}")
        meta = getattr(on_progress, "meta", None)
        if meta is not None:
            meta(device=job_device)
        levels = _Levels(job)
        levels.start()
        on_progress(job_steps.LOADING)
        if pipeline_process.RUN_PIPELINE_IN_SUBPROCESS:
            analysis = run_pipeline_process(
                {"audio_path": job["audio_path"], "whisper_model": whisper_model,
                 "language": job["language"], "diarize": job["diarize"], "segments": segments,
                 "db_path": memory_db_path, "device": job_device},
                on_progress, cancel_event,
            )
            job_storage = storage
        else:
            if not _VERBOSE:
                suppress_ml_noise("thread")
            controller = None
            try:
                controller, job_storage = create_controller(device=job_device, whisper_model=whisper_model,
                                                            diarize=job["diarize"])
                if segments is not None:
                    analysis = controller.analyse_segments(job["audio_path"], segments, job["language"],
                                                           on_progress=on_progress)
                else:
                    analysis = controller.analyse(job["audio_path"], on_progress=on_progress,
                                                  language=job["language"], diarize=job["diarize"])
            finally:
                _release_models(controller)

        if cancel_event.is_set():
            raise PipelineCancelled()

        # Speakers are resolved against memory as it is now, not as it was when
        # the job started: the user may have named, created, merged or deleted
        # speakers, and earlier jobs recomputed profiles, while this one ran.
        # A recording made again is resolved while its old version still feeds
        # the profiles: the same voices find the same speakers.
        on_progress(job_steps.BUILDING)
        memory = SpeakerMemoryService(db_path=memory_db_path)
        transcript = build_transcript(analysis, memory, job["audio_path"])
        transcript.title = job["title"]
        # Done before saving: only quick steps should follow the save.
        levels.join()
        if meta is not None and levels.seconds is not None:
            meta(audio_seconds=levels.seconds)
        on_progress(job_steps.SAVING)
        if transcript_id is None:
            # The job leaves the queue in the same transaction: a backend that
            # stops from here on does not run it again.
            # A live recording keeps when it was made, and the calendar event
            # it was made in; an import has neither.
            job_storage.save(transcript, job_id=job["id"],
                             started_at=job.get("started_at"), ended_at=job.get("ended_at"), event=event_of(job))
            old_speakers = None
        else:
            # The new version replaces the old one's segments; its title, note
            # and id stay. The job leaves the queue in the same transaction.
            try:
                old_speakers = {effective_speaker(s) for s in
                                job_storage.load(transcript_id, with_embeddings=False).segments}
            except ValueError:
                old_speakers = set()
            # Identified speakers keep the text: its highlights and the job's
            # text of edited segments go with its words.
            if not job_storage.replace(transcript_id, transcript, job_id=job["id"],
                                       same_text=kind == "identify_speakers"):
                return transcript_id  # the recording was deleted meanwhile
        # The transcript exists from here on: nothing after the save may fail
        # the job, or a retry would save it twice.
        try:
            commit = CommitService(memory, job_storage)
            if old_speakers is None:
                commit.commit_recognized_speakers(transcript)
            else:
                commit.commit_replaced(transcript, old_speakers)
        except Exception as exc:
            log.error(f"Speaker commit failed for transcript {transcript.db_id}: {exc}")
        try:
            on_saved()
        except Exception as exc:
            log.error(f"Reloading speaker memory failed after transcript {transcript.db_id}: {exc}")
        return transcript.db_id

    return run_job
