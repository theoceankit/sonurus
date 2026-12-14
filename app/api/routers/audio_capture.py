"""Live recording: the audio sources it can take, and the recording itself,
which the backend runs from start to the queue (LiveRecordingService). Its
state is in the queue snapshot, GET /queue and WS /ws/queue."""
import asyncio
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, Field

from app.api.dependencies import get_audio_capture_service, get_live_recording_service, get_mic_activity_service
from app.api.required_models import job_language, require_models
from app.api.refusals import Refusal
from app.api.schemas import LiveRecording, MicWatchResponse, RefusalResponse
from app.config import WHISPER_MODEL
from app.services.audio_capture_service import CapturePermissionError
from app.services.live_recording_service import (
    UNCHANGED, NotRecording, RecordingBusy, RecordingRequest, SourceUnavailable,
)

router = APIRouter()


class AudioSource(BaseModel):
    id: str
    label: str


class AudioSourcesResponse(BaseModel):
    sources: list[AudioSource]


class AudioInputsResponse(BaseModel):
    """The microphones; the default one is not listed (mic_device null)."""
    inputs: list[AudioSource]


class RecordingStartRequest(BaseModel):
    """POST /audio/recording/start. mic_device / system_source null = the
    default; whisper_model null = the default model; language null or
    "auto" = auto-detect; diarize false = no speakers. The recording is
    queued with title, model, language and diarize when it stops.
    live_model: the Whisper model of a light pass that makes rough text while
    it records (null: none); one not downloaded does not stop the recording,
    its state says so."""
    mic: bool
    mic_device: str | None = None
    system: bool
    system_source: str | None = None
    title: str = Field(min_length=1, max_length=200)
    whisper_model: str | None = None
    language: str | None = None
    diarize: bool = True
    live_model: str | None = None


class SourceChange(BaseModel):
    """PATCH /audio/recording/sources/{kind}. on: unmute (true) or mute
    (false); device: another device, null for the default. A field not sent
    stays as it is."""
    on: bool | None = None
    device: str | None = None


@router.get("/audio/capture/sources", response_model=AudioSourcesResponse)
def get_sources(service=Depends(get_audio_capture_service)):
    return AudioSourcesResponse(sources=service.get_sources())


@router.get("/audio/capture/inputs", response_model=AudioInputsResponse)
def get_inputs(service=Depends(get_audio_capture_service)):
    return AudioInputsResponse(inputs=service.get_inputs())


@router.get("/audio/mic-watch", response_model=MicWatchResponse)
def get_mic_watch(service=Depends(get_mic_activity_service)):
    """Whether this system tells when another app holds a microphone (the
    mic_app_active and call_ended events), and whether it names the app."""
    return MicWatchResponse(**service.support())


@router.post("/audio/recording/start", response_model=LiveRecording,
             responses={400: {"model": RefusalResponse,
                              "description": "The recording cannot start; detail says why. A code "
                                             "for a missing model or a microphone permission"},
                        409: {"description": "A recording is already in progress"}})
def start_recording(body: RecordingStartRequest, recording=Depends(get_live_recording_service)):
    whisper_model = body.whisper_model or WHISPER_MODEL
    language = job_language(body.language)
    # Refused now rather than after the recording, when it could not be queued.
    require_models(whisper_model, language, check_diarize=body.diarize)
    request = RecordingRequest(mic=body.mic, mic_device=body.mic_device, system=body.system,
                               system_source=body.system_source, title=body.title.strip(),
                               whisper_model=whisper_model, language=language, diarize=body.diarize,
                               live_model=body.live_model or None)
    try:
        return recording.start(request)
    except RecordingBusy:
        raise HTTPException(status_code=409, detail="A recording is already in progress")
    except CapturePermissionError as e:
        raise Refusal(e.code, str(e))
    except (ValueError, RuntimeError) as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/audio/recording/stop", response_model=LiveRecording,
             responses={409: {"description": "No recording is in progress"}})
def stop_recording(recording=Depends(get_live_recording_service)):
    """Answers at once (phase stopping); the recording is saved and queued
    after, and its end comes over WS /ws/queue."""
    try:
        return recording.stop()
    except NotRecording:
        raise HTTPException(status_code=409, detail="No recording is in progress")


@router.patch("/audio/recording/sources/{kind}", response_model=LiveRecording,
              responses={400: {"model": RefusalResponse,
                               "description": "The source could not start; detail says why, with a "
                                              "code for a microphone permission. It is off and the "
                                              "recording goes on"},
                         409: {"description": "No recording is live"}})
def change_recording_source(kind: Literal["mic", "system"], body: SourceChange,
                            recording=Depends(get_live_recording_service)):
    """Mute, unmute or switch the device of a source while recording. Muting
    stops its capture: nothing of it is recorded until it is on again."""
    device = body.device if "device" in body.model_fields_set else UNCHANGED
    try:
        return recording.set_source(kind, on=body.on, device=device)
    except NotRecording:
        raise HTTPException(status_code=409, detail="No recording is in progress")
    except SourceUnavailable as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except CapturePermissionError as exc:
        raise Refusal(exc.code, str(exc))
    except RuntimeError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


# How often the levels of the sources go out, and the heartbeat without a recording.
LEVELS_INTERVAL = 0.1
_HEARTBEAT_INTERVAL = 10


@router.websocket("/ws/recording/levels")
async def ws_recording_levels(websocket: WebSocket, recording=Depends(get_live_recording_service)):
    """While a recording is live, about ten times a second how loud each source
    is: {"type": "levels", "mic": dB | null, "system": dB | null}. Measured only
    while someone listens; heartbeats without a recording keep it open. Apart
    from WS /ws/queue, which the Electron main process listens to as well."""
    await websocket.accept()
    quiet = 0.0
    try:
        while True:
            levels = await asyncio.to_thread(recording.levels)
            if levels is not None:
                quiet = 0.0
                await websocket.send_json({"type": "levels", **levels})
            else:
                quiet += LEVELS_INTERVAL
                if quiet >= _HEARTBEAT_INTERVAL:
                    quiet = 0.0
                    await websocket.send_json({"type": "heartbeat"})
            await asyncio.sleep(LEVELS_INTERVAL)
    except (WebSocketDisconnect, RuntimeError):
        pass
