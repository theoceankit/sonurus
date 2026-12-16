"""Transcription queue API.

Jobs are persisted and run one at a time by TranscriptionQueue (see
app/services/transcription_queue.py). WS /ws/queue streams a snapshot of the
queue after every change, plus job_done / job_failed events.
"""
import asyncio
import os

from fastapi import APIRouter, Depends, HTTPException, Query, WebSocket, WebSocketDisconnect

import app.config as config
from app.api.dependencies import get_transcription_queue
from app.api.refusals import Refusal
from app.api.required_models import job_language, require_models
from app.api.schemas import (
    JobDeleted, JobIdsRequest, JobsDeleted, JobUpdateRequest, JobWaveformResponse, LiveTextResponse, QueueJob, QueueOrderRequest, QueueSettingsRequest,
    QueueSnapshot, RefusalResponse, TranscribeRequest,
)
from app.config import WHISPER_MODEL
from app.logger import get_logger
from app.services.audio_store import discard_import, import_audio
from app.services.transcription_queue import (
    JobNotFailed, JobNotFound, JobRunning, TranscriptionQueue,
)
from app.services.waveform import WINDOWS_PER_SECOND, WaveformError, bar_levels, ensure_levels

logger = get_logger("transcription")

router = APIRouter(tags=["transcription"])

_HEARTBEAT_INTERVAL = 10  # seconds between heartbeats when the queue is quiet


# ── Queue ─────────────────────────────────────────────────────────────────────

@router.get("/queue", response_model=QueueSnapshot)
def get_queue(queue: TranscriptionQueue = Depends(get_transcription_queue)):
    return queue.snapshot()


@router.post("/queue/start", response_model=QueueSnapshot)
def start_queue(queue: TranscriptionQueue = Depends(get_transcription_queue)):
    queue.start()
    return queue.snapshot()


@router.post("/queue/pause", response_model=QueueSnapshot)
def pause_queue(queue: TranscriptionQueue = Depends(get_transcription_queue)):
    queue.pause()
    return queue.snapshot()


@router.put("/queue/settings", response_model=QueueSnapshot)
def update_settings(body: QueueSettingsRequest, queue: TranscriptionQueue = Depends(get_transcription_queue)):
    queue.set_start_mode(body.start_mode)
    return queue.snapshot()


@router.put("/queue/order", response_model=QueueSnapshot)
def reorder(body: QueueOrderRequest, queue: TranscriptionQueue = Depends(get_transcription_queue)):
    try:
        queue.reorder(body.job_ids)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return queue.snapshot()


# ── Jobs ──────────────────────────────────────────────────────────────────────

@router.post("/queue/jobs", response_model=QueueJob, responses={400: {"model": RefusalResponse}})
async def add_job(body: TranscribeRequest, queue: TranscriptionQueue = Depends(get_transcription_queue)):
    whisper_model = body.whisper_model or WHISPER_MODEL
    language = job_language(body.language)
    require_models(whisper_model, language, check_diarize=body.diarize)

    # Named, not shown by path: the message is for the user.
    name = os.path.basename(body.audio_path)
    if not os.path.isfile(body.audio_path):
        raise Refusal("audio_not_found", f'"{name}" could not be found.')
    if not os.access(body.audio_path, os.R_OK):
        raise Refusal("audio_not_readable", f'"{name}" could not be read.')

    # Copy an imported file now: the job and the transcript must not depend
    # on the user's original, which may be moved or deleted meanwhile.
    try:
        audio_path = await asyncio.to_thread(import_audio, body.audio_path, config.RECORDINGS_DIR)
    except OSError:
        logger.exception("Could not copy %s into recordings/", body.audio_path)
        raise Refusal("audio_copy_failed", f'"{name}" could not be copied.')
    title = body.title or os.path.splitext(os.path.basename(body.audio_path))[0]
    try:
        return queue.add(audio_path=audio_path, title=title, whisper_model=whisper_model, language=language,
                         diarize=body.diarize)
    except Exception:
        discard_import(audio_path, config.RECORDINGS_DIR)
        raise


@router.patch("/queue/jobs/{job_id}", response_model=QueueJob, responses={400: {"model": RefusalResponse}, 409: {"model": RefusalResponse}})
def update_job(job_id: str, body: JobUpdateRequest,
               queue: TranscriptionQueue = Depends(get_transcription_queue)):
    fields = {}
    if "title" in body.model_fields_set and body.title is not None:
        fields["title"] = body.title
    if "whisper_model" in body.model_fields_set and body.whisper_model is not None:
        fields["whisper_model"] = body.whisper_model
    if "language" in body.model_fields_set:
        fields["language"] = job_language(body.language)
    if body.diarize is not None:
        fields["diarize"] = body.diarize
    try:
        kind = queue.get(job_id)["kind"]
    except JobNotFound:
        raise HTTPException(status_code=404, detail="Job not found")
    # A job over a finished recording keeps the recording's title; identifying
    # its speakers has nothing else to choose either.
    fixed = {"title"} if kind == "transcribe_again" else {"title", "whisper_model", "language", "diarize"}
    if kind != "transcribe" and fixed & set(fields):
        raise Refusal("job_settings_fixed", "These settings of this job cannot be changed.")
    require_models(fields.get("whisper_model"), fields.get("language"), check_diarize=fields.get("diarize", False))
    try:
        return queue.update(job_id, **fields)
    except JobNotFound:
        raise HTTPException(status_code=404, detail="Job not found")
    except JobRunning:
        raise Refusal("job_running", "This job has started and can no longer be changed.", status_code=409)


@router.post("/queue/jobs/delete", response_model=JobsDeleted)
async def delete_jobs(body: JobIdsRequest, queue: TranscriptionQueue = Depends(get_transcription_queue)):
    """Delete several jobs and their audio in one go (a running one among them
    is stopped first). Jobs already gone, such as one that finished meanwhile,
    are passed over."""
    return JobsDeleted(deleted=await asyncio.to_thread(queue.delete_many, body.ids))


@router.delete("/queue/jobs/{job_id}", response_model=JobDeleted)
async def delete_job(job_id: str, queue: TranscriptionQueue = Depends(get_transcription_queue)):
    """Delete a job and its audio (a running job is stopped first)."""
    if not await asyncio.to_thread(queue.delete, job_id):
        raise HTTPException(status_code=404, detail="Job not found")
    return JobDeleted(deleted=True)


@router.post("/queue/jobs/{job_id}/retry", response_model=QueueJob, responses={400: {"model": RefusalResponse}})
def retry_job(job_id: str, queue: TranscriptionQueue = Depends(get_transcription_queue)):
    try:
        job = queue.get(job_id)
        if job["status"] == "failed":
            # A retry that would fail again at once is refused, like add / edit.
            require_models(job["whisper_model"] if job["kind"] != "identify_speakers" else None,
                           job["language"], check_diarize=job["diarize"])
        return queue.retry(job_id)
    except JobNotFound:
        raise HTTPException(status_code=404, detail="Job not found")
    except JobNotFailed:
        raise HTTPException(status_code=409, detail="Only a failed job can be retried")


@router.get(
    "/queue/jobs/{job_id}/live-text",
    response_model=LiveTextResponse,
    responses={404: {"description": "No such job"}},
)
def get_job_live_text(job_id: str, queue: TranscriptionQueue = Depends(get_transcription_queue)):
    """The text the light pass of the live recording this job came from made
    while it was recorded (empty for a job without one): the job's page shows
    it until the transcript is saved, which deletes it with the job."""
    try:
        queue.get(job_id)
    except JobNotFound:
        raise HTTPException(status_code=404, detail="Job not found")
    return LiveTextResponse(fragments=queue.live_text(job_id) or [])


@router.get(
    "/queue/jobs/{job_id}/waveform",
    response_model=JobWaveformResponse,
    responses={
        404: {"description": "No such job, or its audio file is gone"},
        500: {"description": "The audio could not be read"},
    },
)
def get_job_waveform(
    job_id: str,
    bars: int = Query(ge=1, le=2000),
    queue: TranscriptionQueue = Depends(get_transcription_queue),
):
    """Heights for the player's waveform of a job's audio, over its whole
    length, and that length in seconds: the player shows a running job filling
    it up. A running job works the levels out as it starts; if they are not
    cached yet, this waits for them."""
    try:
        audio_path = queue.get(job_id)["audio_path"]
    except JobNotFound:
        raise HTTPException(status_code=404, detail="Job not found")
    try:
        db = ensure_levels(audio_path, config.RECORDINGS_DIR)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Audio file not found")
    except WaveformError as e:
        logger.warning(f"Waveform of job {job_id}: {e}")
        raise HTTPException(status_code=500, detail="Could not read the audio")
    duration = len(db) / WINDOWS_PER_SECOND
    return JobWaveformResponse(levels=bar_levels(db, bars, 0, max(duration, 1 / WINDOWS_PER_SECOND)),
                               duration=duration)


# ── Live updates ──────────────────────────────────────────────────────────────

@router.websocket("/ws/queue")
async def ws_queue(websocket: WebSocket, queue: TranscriptionQueue = Depends(get_transcription_queue)):
    """Sends the current snapshot, the live recording's and the running job's
    text so far, then every snapshot and event. Heartbeats keep the connection
    alive while nothing changes."""
    await websocket.accept()
    loop = asyncio.get_running_loop()
    events: asyncio.Queue = asyncio.Queue()

    def on_event(event: dict) -> None:
        try:
            loop.call_soon_threadsafe(events.put_nowait, event)
        except RuntimeError:
            pass  # event loop already closed

    unsubscribe = queue.subscribe(on_event)
    try:
        await websocket.send_json(queue.snapshot())
        for text in (queue.recording_text_event(), queue.text_event()):
            if text is not None:
                await websocket.send_json(text)
        while True:
            try:
                event = await asyncio.wait_for(events.get(), timeout=_HEARTBEAT_INTERVAL)
            except asyncio.TimeoutError:
                event = {"type": "heartbeat"}
            await websocket.send_json(event)
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        unsubscribe()
