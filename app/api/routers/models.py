import asyncio
import threading
import uuid
from asyncio import CancelledError
from concurrent.futures import ThreadPoolExecutor

from fastapi import APIRouter, Depends, WebSocket
from fastapi.responses import JSONResponse

import app.config as config
from app.api.dependencies import get_transcription_queue
from app.api.download_events import DownloadJobs, stream
from app.api.schemas import ModelInfo, ModelsFolder
from app.services.model_service import BundledModelError, ModelDownloadError, ModelService, WHISPER_CATALOG, DIARIZATION_CATALOG, ALIGNMENT_CATALOG
from app.logger import get_logger

log = get_logger("models")

router = APIRouter(tags=["models"])

_executor = ThreadPoolExecutor(max_workers=2)

_HEARTBEAT_INTERVAL = 15  # seconds between heartbeats when no progress arrives



# job_id → its events; those of a finished download stay for the last 16.
_download_jobs = DownloadJobs()
# job_id → threading.Event for cancellation
_cancel_events: dict[str, threading.Event] = {}
# model_id → job_id of its running download: one download per model, since two
# would write into the same cache (e.g. two queued jobs failing on one missing
# alignment model). A second POST joins the running one.
_running_downloads: dict[str, str] = {}
_running_lock = threading.Lock()


def active_downloads() -> bool:
    """A model download is running (the backend must not restart now)."""
    return bool(_cancel_events)


def shutdown_executor():
    _executor.shutdown(wait=False)


def _make_service() -> ModelService:
    return ModelService(config.WHISPER_MODELS_DIR, config.ALIGNMENT_MODELS_DIR)


@router.get("/models", response_model=list[ModelInfo])
def list_models():
    return _make_service().list_models()


@router.get("/models/folder", response_model=ModelsFolder)
def models_folder():
    # The folder of all three kinds; it appears with the first download.
    return {"path": str(config.MODELS_DIR), "exists": config.MODELS_DIR.is_dir()}


@router.delete("/models/{model_id}")
def delete_model(model_id: str, queue=Depends(get_transcription_queue)):
    if model_id in DIARIZATION_CATALOG:
        return JSONResponse({"detail": str(BundledModelError(model_id))}, status_code=400)
    running = queue.running_job()
    # The running job has loaded these files; it may still need them. Its
    # alignment model is known only for an explicit language.
    in_use = (running["whisper_model"], running["language"]) if running else ()
    if model_id in in_use:
        return JSONResponse({"detail": "In use by the running transcription"}, status_code=409)
    try:
        _make_service().delete_model(model_id)
    except FileNotFoundError:
        return JSONResponse({"detail": f'Model "{model_id}" is not installed'}, status_code=404)
    except ValueError:
        return JSONResponse({"detail": f"Unknown model '{model_id}'"}, status_code=422)
    return {"deleted": model_id}


@router.post("/models/{model_id}/download")
async def download_model(model_id: str):
    svc = _make_service()
    try:
        svc.is_installed(model_id)
    except ValueError:
        return JSONResponse({"detail": f"Unknown model '{model_id}'"}, status_code=422)
    if model_id in DIARIZATION_CATALOG:
        return JSONResponse({"detail": str(BundledModelError(model_id))}, status_code=400)

    with _running_lock:
        running = _running_downloads.get(model_id)
        if running is not None:
            log.info(f"Download already running: {model_id} (job {running})")
            return {"job_id": running}
        job_id = str(uuid.uuid4())
        q = _download_jobs.start(job_id)
        cancel_event = threading.Event()
        _cancel_events[job_id] = cancel_event
        _running_downloads[model_id] = job_id

    def _run():
        log.info(f"Download started: {model_id} (job {job_id})")
        try:
            service = _make_service()
            service.download_model(model_id, cancel_event=cancel_event, on_progress=q.put)
            q.put({"type": "done"})
            log.info(f"Download complete: {model_id}")
        except CancelledError:
            log.info(f"Download cancelled: {model_id}")
            q.put({"type": "cancelled"})
        except ModelDownloadError as exc:
            log.error(f"Download error ({exc.code}): {model_id}: {exc}")
            q.put({"type": "error", "message": str(exc), "code": exc.code})
        except ValueError as exc:
            log.error(f"Download error (ValueError): {model_id}: {exc}")
            q.put({"type": "error", "message": str(exc), "code": "failed"})
        except Exception as exc:
            log.error(f"Download error: {model_id}: {exc}", exc_info=True)
            q.put({"type": "error", "message": str(exc), "code": "failed"})
        finally:
            with _running_lock:
                _cancel_events.pop(job_id, None)
                _running_downloads.pop(model_id, None)
            _download_jobs.finish(job_id)

    loop = asyncio.get_running_loop()
    loop.run_in_executor(_executor, _run)
    return {"job_id": job_id}


@router.delete("/models/{model_id}/download/{job_id}")
async def cancel_download(model_id: str, job_id: str):
    if model_id not in WHISPER_CATALOG and model_id not in DIARIZATION_CATALOG and model_id not in ALIGNMENT_CATALOG:
        return JSONResponse({"detail": f"Unknown model '{model_id}'"}, status_code=422)
    if job_id not in _cancel_events:
        return JSONResponse({"detail": f"No active download job '{job_id}'"}, status_code=404)
    _cancel_events[job_id].set()
    return {"cancelled": job_id}


@router.websocket("/ws/models/{job_id}")
async def ws_download_progress(websocket: WebSocket, job_id: str):
    await stream(websocket, _download_jobs.get(job_id), _HEARTBEAT_INTERVAL)
