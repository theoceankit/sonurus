from functools import lru_cache

import app.config as config
from app.services.app_settings import AppSettings, job_device
from app.services.speaker_memory_service import SpeakerMemoryService
from app.services.transcript_storage_service import TranscriptStorageService


@lru_cache(maxsize=1)
def get_memory_service() -> SpeakerMemoryService:
    # The API's instance owns the photo files (deletes them with their speaker).
    return SpeakerMemoryService(db_path=config.DB_PATH, photos_dir=config.SPEAKER_PHOTOS_DIR)


@lru_cache(maxsize=1)
def get_app_settings() -> AppSettings:
    return AppSettings(db_path=config.DB_PATH)


@lru_cache(maxsize=1)
def get_calendar_service():
    from app.services.calendar_service import CalendarService
    return CalendarService(db_path=config.DB_PATH, files_dir=config.CALENDARS_DIR)


@lru_cache(maxsize=1)
def get_storage_service() -> TranscriptStorageService:
    return TranscriptStorageService(db_path=config.DB_PATH)


from fastapi import Depends


def get_event_link_service(storage: TranscriptStorageService = Depends(get_storage_service),
                           calendars=Depends(get_calendar_service)):
    """Over the API's own storage and calendars, so overrides of either reach it."""
    from app.services.event_link_service import EventLinkService
    return EventLinkService(storage=storage, calendars=calendars)


from app.services.audio_capture_service import AudioCaptureService


@lru_cache(maxsize=1)
def get_audio_capture_service() -> AudioCaptureService:
    return AudioCaptureService()


from app.services.job_store import JobStore
from app.services.transcription_job import make_job_runner
from app.services.transcription_queue import TranscriptionQueue


@lru_cache(maxsize=1)
def get_transcription_queue() -> TranscriptionQueue:
    """The queue; its worker is started and stopped by the app lifespan."""
    memory = get_memory_service()
    run_job = make_job_runner(storage=get_storage_service(), memory_db_path=config.DB_PATH, on_saved=memory.reload,
                              device=lambda: job_device(get_app_settings()))
    return TranscriptionQueue(JobStore(db_path=config.DB_PATH), run_job, recordings_dir=config.RECORDINGS_DIR)


from app.services.gpu_pack import GpuPack


@lru_cache(maxsize=1)
def get_gpu_pack() -> GpuPack:
    return GpuPack(gpu_dir=config.GPU_DIR, manifest_path=config.GPU_MANIFEST)


from app.services.live_recording_service import LiveModelMissing, LiveRecordingService


def make_live_transcription(model: str, language: str | None, on_text, on_state):
    """The light pass of a live recording on a downloaded Whisper model;
    LiveModelMissing for one that is not."""
    from app.services.live_transcription import LiveTranscription
    from app.services.model_service import WHISPER_CATALOG, ModelService
    if model not in WHISPER_CATALOG or not ModelService(config.WHISPER_MODELS_DIR,
                                                         config.ALIGNMENT_MODELS_DIR).is_installed(model):
        raise LiveModelMissing(model)
    return LiveTranscription(model, language, str(config.WHISPER_MODELS_DIR), on_text=on_text, on_state=on_state)


@lru_cache(maxsize=1)
def get_live_recording_service() -> LiveRecordingService:
    """The one live recording; let go of by the app lifespan."""
    return LiveRecordingService(get_audio_capture_service(), get_transcription_queue(),
                                live_factory=make_live_transcription)


from app.services.mic_activity_service import MicActivityService, mic_driver


@lru_cache(maxsize=1)
def get_mic_activity_service() -> MicActivityService:
    """Who else holds a microphone; started and stopped by the app lifespan."""
    capture = get_audio_capture_service()
    return MicActivityService(mic_driver(capture.capture_bin), get_transcription_queue(), capture,
                              get_live_recording_service())
