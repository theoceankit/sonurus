import os

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import FileResponse

from app.services.commit_service import CommitService
from app.services.speaker_memory_service import (
    EmailNeedsName, EmailTaken, HandleNeedsName, HandleTaken, InvalidEmail, InvalidHandle, PhotoNeedsName,
    SpeakerMemoryService, PALETTE_SIZE,
)
from app.services.speaker_photos import MAX_PHOTO_BYTES, MEDIA_TYPES, PHOTO_TYPES, photo_path
from app.services.transcript_storage_service import TranscriptStorageService
from app.services.voice_sample import pick_voice_sample
from app.api.dependencies import (
    get_live_recording_service, get_memory_service, get_storage_service, get_transcription_queue,
)
from app.api.refusals import Refusal
from app.api.schemas import (
    SpeakerResponse, SpeakerCreateRequest, SpeakerUpdateRequest, HandleFormatBody, HandleSuggestionResponse,
    RefusalResponse, SpeakerDeleteResponse, SpeakerMergeRequest, SpeakerMergeResponse, SpeakerTranscriptItem, SpeakerSampleResponse,
)

router = APIRouter(prefix="/speakers", tags=["speakers"])


def _speaker_response(spk_id, memory, stats, emails=None) -> SpeakerResponse:
    """emails: every speaker's addresses read once, for a list; else read for this one."""
    return SpeakerResponse(
        id=spk_id,
        name=memory.get_name(spk_id),
        handle=memory.get_handle(spk_id),
        handle_manual=memory.is_handle_manual(spk_id),
        color_index=memory.get_color_index(spk_id) or 0,
        photo=memory.get_photo(spk_id),
        emails=emails.get(spk_id, []) if emails is not None else memory.get_emails(spk_id),
        **stats.get(spk_id, {}),
    )


def handle_refusal(exc: ValueError, memory: SpeakerMemoryService) -> Refusal:
    """The refusal for a handle error of SpeakerMemoryService."""
    if isinstance(exc, HandleTaken):
        owner = memory.get_name(exc.owner_id)
        return Refusal("handle_taken", f"@{exc.handle} is taken by {owner or 'another speaker'}.", 409)
    if isinstance(exc, HandleNeedsName):
        return Refusal("handle_needs_name", "Give the speaker a name first.")
    return Refusal("handle_invalid", "Use lowercase Latin letters, digits, dots, hyphens and underscores, "
                                     "up to 32, starting with a letter or a digit.")


HANDLE_ERRORS = (InvalidHandle, HandleTaken, HandleNeedsName)


def email_refusal(exc: ValueError, memory: SpeakerMemoryService) -> Refusal:
    """The refusal for an email error of SpeakerMemoryService."""
    if isinstance(exc, EmailTaken):
        owner = memory.get_name(exc.owner_id)
        return Refusal("email_taken", f"{exc.email} is used by {owner or 'another speaker'}.", 409)
    if isinstance(exc, EmailNeedsName):
        return Refusal("email_needs_name", "Give the speaker a name first.")
    return Refusal("email_invalid", "Enter an email address such as name@example.com.")


EMAIL_ERRORS = (InvalidEmail, EmailTaken, EmailNeedsName)


def _require_idle(queue, recording) -> None:
    """409 while a job runs or a recording goes. A running pipeline job would
    write a speaker's profile back when it commits; wait for it (and for a
    recording that feeds the next job). Queued jobs are fine: they resolve
    speakers when they run."""
    if queue.is_running():
        raise HTTPException(status_code=409, detail="A transcription is in progress")
    if recording.is_recording():
        raise HTTPException(status_code=409, detail="A recording is in progress")


def _require_speaker(spk_id, memory, stats) -> None:
    """404 unless memory knows the speaker or some segment is assigned to it."""
    if spk_id not in memory.speaker_ids() and spk_id not in stats:
        raise HTTPException(status_code=404, detail="Speaker not found")


@router.get("", response_model=list[SpeakerResponse])
def list_speakers(
    memory: SpeakerMemoryService = Depends(get_memory_service),
    storage: TranscriptStorageService = Depends(get_storage_service),
):
    """Every speaker: with a voice profile, a name, or assigned segments.
    Named speakers first (by name), then unnamed ones (most recently seen first).
    Speakers that tie keep one order: the most recently seen first, then by id."""
    stats = storage.speaker_stats()
    emails = memory.emails_by_speaker()
    rows = [_speaker_response(spk_id, memory, stats, emails) for spk_id in memory.speaker_ids() | set(stats)]
    # Stable sorts, last key first.
    rows.sort(key=lambda r: r.id)
    rows.sort(key=lambda r: r.last_seen, reverse=True)
    unnamed = [r for r in rows if r.name is None]
    named = sorted((r for r in rows if r.name is not None), key=lambda r: r.name.strip().casefold())
    return named + unnamed


@router.post(
    "", response_model=SpeakerResponse, status_code=201,
    responses={400: {"model": RefusalResponse}, 409: {"model": RefusalResponse}},
)
def create_speaker(body: SpeakerCreateRequest, memory: SpeakerMemoryService = Depends(get_memory_service)):
    """A named speaker no recording has yet. Only names and metadata are written:
    with no segments there is no voice profile, so the speaker is not recognized
    until segments are assigned to them and CommitService computes one."""
    if body.color_index is not None and not 0 <= body.color_index < PALETTE_SIZE:
        raise HTTPException(status_code=400, detail=f"color_index must be in 0..{PALETTE_SIZE - 1}")
    handle = body.handle if body.handle and body.handle.strip() else None
    try:
        spk_id = memory.create_named_speaker(body.name, handle=handle)
    except HANDLE_ERRORS as exc:
        raise handle_refusal(exc, memory)
    if body.color_index is not None:
        memory.set_color(spk_id, body.color_index)
    return _speaker_response(spk_id, memory, {})


@router.get("/handle-suggestion", response_model=HandleSuggestionResponse)
def handle_suggestion(
    name: str,
    exclude: str | None = None,
    memory: SpeakerMemoryService = Depends(get_memory_service),
):
    """The handle a speaker named name gets now: in the handle format, numbered
    when taken. exclude: the speaker being renamed, whose own handle is free to it."""
    return HandleSuggestionResponse(handle=memory.suggest_handle(name, exclude_id=exclude))


@router.get("/handle-format", response_model=HandleFormatBody)
def get_handle_format(memory: SpeakerMemoryService = Depends(get_memory_service)):
    return HandleFormatBody(format=memory.get_handle_format())


@router.put("/handle-format", response_model=HandleFormatBody)
def set_handle_format(body: HandleFormatBody, memory: SpeakerMemoryService = Depends(get_memory_service)):
    """For speakers named from now on; handles already given stay."""
    memory.set_handle_format(body.format)
    return HandleFormatBody(format=memory.get_handle_format())


@router.patch(
    "/{speaker_id}", response_model=SpeakerResponse,
    responses={400: {"model": RefusalResponse}, 409: {"model": RefusalResponse}},
)
def update_speaker(
    speaker_id: str,
    body: SpeakerUpdateRequest,
    memory: SpeakerMemoryService = Depends(get_memory_service),
    storage: TranscriptStorageService = Depends(get_storage_service),
):
    if body.name is None and body.color_index is None and body.handle is None and body.emails is None:
        raise HTTPException(status_code=400, detail="Provide name, color_index, handle and/or emails")
    if body.color_index is not None and not 0 <= body.color_index < PALETTE_SIZE:
        raise HTTPException(status_code=400, detail=f"color_index must be in 0..{PALETTE_SIZE - 1}")
    stats = storage.speaker_stats()
    _require_speaker(speaker_id, memory, stats)
    # "" (or spaces) is the handle made from the name.
    handle = body.handle if body.handle is None or body.handle.strip() else ""
    emails = None
    if body.emails is not None:
        try:
            emails = memory.check_emails(speaker_id, body.emails, named=bool(body.name or memory.get_name(speaker_id)))
        except EMAIL_ERRORS as exc:
            raise email_refusal(exc, memory)
    try:
        # Checked before anything is written, so a refused handle changes nothing.
        if handle:
            memory.check_handle(handle, exclude_id=speaker_id)
        if handle is not None and body.name is None and not memory.get_name(speaker_id):
            raise HandleNeedsName("Only a speaker with a name has a handle")
        if body.name is not None:
            with memory.lock:  # no reload or other rename between the two
                memory.set_name(speaker_id, body.name)
                memory.save_names_only()
            storage.reindex_notes_mentioning(speaker_id)
            # A voice no job recognized has segments but no profile: naming it
            # must make it recognizable, as naming it in the editor does.
            CommitService(memory, storage).commit_speaker(speaker_id)
        if handle is not None:
            memory.set_handle(speaker_id, handle or None)
    except HANDLE_ERRORS as exc:
        raise handle_refusal(exc, memory)
    if emails is not None:
        try:
            memory.set_emails(speaker_id, emails)
        except EMAIL_ERRORS as exc:  # taken meanwhile
            raise email_refusal(exc, memory)
    if body.color_index is not None:
        memory.set_color(speaker_id, body.color_index)
    return _speaker_response(speaker_id, memory, stats)


@router.delete("/{speaker_id}", response_model=SpeakerDeleteResponse)
def delete_speaker(
    speaker_id: str,
    memory: SpeakerMemoryService = Depends(get_memory_service),
    storage: TranscriptStorageService = Depends(get_storage_service),
    recording=Depends(get_live_recording_service),
    queue=Depends(get_transcription_queue),
):
    _require_idle(queue, recording)
    _require_speaker(speaker_id, memory, storage.speaker_stats())
    return SpeakerDeleteResponse(**CommitService(memory, storage).delete_speaker(speaker_id))


@router.post(
    "/{speaker_id}/merge", response_model=SpeakerMergeResponse,
    responses={400: {"model": RefusalResponse}},
)
def merge_speaker(
    speaker_id: str,
    body: SpeakerMergeRequest,
    memory: SpeakerMemoryService = Depends(get_memory_service),
    storage: TranscriptStorageService = Depends(get_storage_service),
    recording=Depends(get_live_recording_service),
    queue=Depends(get_transcription_queue),
):
    """Merge the speaker into body.into_id: see CommitService.merge_speaker()."""
    _require_idle(queue, recording)
    stats = storage.speaker_stats()
    _require_speaker(speaker_id, memory, stats)
    _require_speaker(body.into_id, memory, stats)
    if body.into_id == speaker_id:
        raise Refusal("merge_into_self", "Choose another speaker to merge into.")
    moved = CommitService(memory, storage).merge_speaker(speaker_id, body.into_id)
    return SpeakerMergeResponse(
        speaker=_speaker_response(body.into_id, memory, storage.speaker_stats()), **moved,
    )


@router.get("/{speaker_id}/transcripts", response_model=list[SpeakerTranscriptItem])
def speaker_transcripts(
    speaker_id: str,
    memory: SpeakerMemoryService = Depends(get_memory_service),
    storage: TranscriptStorageService = Depends(get_storage_service),
):
    rows = storage.transcripts_for_speaker(speaker_id)
    if not rows and speaker_id not in memory.speaker_ids():
        raise HTTPException(status_code=404, detail="Speaker not found")
    return [
        SpeakerTranscriptItem(**{k: v for k, v in row.items() if k != "audio_file"},
                              has_audio=bool(row["audio_file"]) and os.path.isfile(row["audio_file"]))
        for row in rows
    ]


@router.get("/{speaker_id}/sample", response_model=SpeakerSampleResponse)
def speaker_sample(
    speaker_id: str,
    transcript_id: int | None = None,
    memory: SpeakerMemoryService = Depends(get_memory_service),
    storage: TranscriptStorageService = Depends(get_storage_service),
):
    """A segment to play as the speaker's voice: the one closest to their
    voice profile whose audio file still exists (optionally within one transcript)."""
    segments = storage.speaker_segments(speaker_id, transcript_id)
    if not segments and speaker_id not in memory.speaker_ids():
        raise HTTPException(status_code=404, detail="Speaker not found")
    sample = pick_voice_sample(segments, memory.known_speakers.get(speaker_id), os.path.isfile)
    if sample is None:
        raise HTTPException(status_code=404, detail="No audio available for this speaker")
    return SpeakerSampleResponse(**sample)


@router.put(
    "/{speaker_id}/photo", response_model=SpeakerResponse,
    responses={400: {"model": RefusalResponse}, 413: {}, 415: {}},
    openapi_extra={"requestBody": {"required": True, "content": {
        mime: {"schema": {"type": "string", "format": "binary"}} for mime in PHOTO_TYPES
    }}},
)
async def set_speaker_photo(
    speaker_id: str,
    request: Request,
    memory: SpeakerMemoryService = Depends(get_memory_service),
    storage: TranscriptStorageService = Depends(get_storage_service),
):
    """The speaker's photo: the raw body, already cropped to a square by the UI.
    Only a named speaker has one. The backend is the only writer of the photos dir."""
    mime = request.headers.get("content-type", "").split(";")[0].strip().lower()
    if mime not in PHOTO_TYPES:
        raise HTTPException(status_code=415, detail=f"Unsupported photo type: {mime or 'none'}")
    stats = storage.speaker_stats()
    _require_speaker(speaker_id, memory, stats)
    data = bytearray()
    async for chunk in request.stream():
        data += chunk
        if len(data) > MAX_PHOTO_BYTES:
            raise HTTPException(status_code=413, detail="The photo is larger than 2 MB")
    try:
        memory.set_photo(speaker_id, bytes(data), mime)
    except PhotoNeedsName:
        raise Refusal("photo_needs_name", "Give the speaker a name first.")
    except ValueError as e:
        raise HTTPException(status_code=415, detail=str(e))
    except OSError as e:
        raise HTTPException(status_code=500, detail=f"Could not save the photo: {e}")
    return _speaker_response(speaker_id, memory, stats)


@router.delete("/{speaker_id}/photo", response_model=SpeakerResponse)
def remove_speaker_photo(
    speaker_id: str,
    memory: SpeakerMemoryService = Depends(get_memory_service),
    storage: TranscriptStorageService = Depends(get_storage_service),
):
    stats = storage.speaker_stats()
    _require_speaker(speaker_id, memory, stats)
    memory.remove_photo(speaker_id)
    return _speaker_response(speaker_id, memory, stats)


@router.get("/{speaker_id}/photo", response_class=FileResponse)
def speaker_photo(speaker_id: str, memory: SpeakerMemoryService = Depends(get_memory_service)):
    """The photo file. Its name changes with every upload, so the UI asks for
    ?v=<photo> and the response may be cached for good."""
    name = memory.get_photo(speaker_id)
    path = photo_path(name, memory.photos_dir) if name and memory.photos_dir else None
    if path is None:
        raise HTTPException(status_code=404, detail="No photo for this speaker")
    return FileResponse(path, media_type=MEDIA_TYPES[path.suffix],
                        headers={"Cache-Control": "private, max-age=31536000, immutable"})
