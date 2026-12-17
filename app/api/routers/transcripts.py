import os
import uuid as _uuid
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import FileResponse
from starlette.background import BackgroundTask

import app.config as config
from app.logger import get_logger
from app.services.transcript_storage_service import (
    ANY_VERSION, HighlightRefused, NoteVersionConflict, PinOrderStale, TranscriptStorageService,
)
from app.services.speaker_memory_service import PALETTE_SIZE, SpeakerMemoryService
from app.services.commit_service import CommitService
from app.api.dependencies import get_event_link_service, get_memory_service, get_storage_service, get_transcription_queue
from app.api.required_models import job_language, require_models
from app.config import WHISPER_MODEL
from app.services.transcription_queue import TranscriptBusy, TranscriptionQueue
from app.api.routers.speakers import EMAIL_ERRORS, HANDLE_ERRORS, email_refusal, handle_refusal
from app.models.segment import UNASSIGNED
from app.api.refusals import Refusal
from app.api.schemas import (
    QueueJob, RecordingEvent, RecordingEventRequest, TranscribeAgainManyRequest, TranscribeAgainRequest, TranscriptListItem, TranscriptResponse, SegmentResponse, TranscriptUpdateRequest,
    TranscriptIdsRequest, TranscriptsOpenedRequest, TranscriptsPinnedRequest, PinOrderRequest,
    SegmentTextRequest, HighlightAdded, HighlightCommentRequest, HighlightRangeRequest, HighlightResponse,
    SpeakerCandidate, UnknownSpeakerCandidates, VoiceClip, SpeakerAssignmentRequest,
    SpeakerAssignmentResponse, SpeakerAssignmentUndoRequest, WaveformResponse, RefusalResponse,
    NoteResponse, NoteRequest, NoteSaved, NoteConflictResponse, NoteWriterKind,
)
from app.services import audio_export
from app.services.audio_store import discard_levels
from app.services.transcript_text import effective_speaker
from app.services.speaker_candidates import is_possible_match, possible_match_candidates, rank_candidates, voice_centroid
from app.services.voice_sample import pick_voice_sample
from app.services.waveform import WINDOWS_PER_SECOND, WaveformError, bar_levels, ensure_levels

router = APIRouter(prefix="/transcripts", tags=["transcripts"])

log = get_logger("TranscriptsAPI")


def _recompute_after_delete(speaker_ids, memory, storage) -> None:
    """Deleted segments must no longer contribute to speaker profiles (I4):
    recompute each affected speaker from the remaining DB segments, or drop
    unnamed speakers that have no segments left."""
    commit_svc = CommitService(memory, storage)
    for spk_id in speaker_ids:
        if spk_id:
            commit_svc.recompute_or_remove(spk_id)


_BUSY = {409: {"model": RefusalResponse}}


def _refuse_if_busy(queue: TranscriptionQueue, transcript_id: int) -> None:
    """A recording waiting to be transcribed again or to have its speakers
    identified keeps its text and speakers until then: the job replaces them.
    A failed job does not hold it: the recording is as it was until a retry."""
    job = queue.job_for_transcript(transcript_id)
    if job is not None and job["status"] != "failed":
        raise Refusal("transcript_busy", "This recording is in the transcription queue. Wait until it is done.",
                      status_code=409)


def _load(storage: TranscriptStorageService, transcript_id: int):
    try:
        return storage.load(transcript_id, with_embeddings=False)
    except ValueError:
        raise HTTPException(status_code=404, detail="Transcript not found")


def _check_new_speaker_color(color_index: int | None, creates_speaker: bool) -> None:
    """color_index is only meaningful for a speaker created by name, and must be in the palette."""
    if color_index is None:
        return
    if not creates_speaker:
        raise HTTPException(status_code=400, detail="color_index is only allowed when creating a speaker by name")
    if not 0 <= color_index < PALETTE_SIZE:
        raise HTTPException(status_code=400, detail=f"color_index must be in 0..{PALETTE_SIZE - 1}")


def _create_speaker(memory: SpeakerMemoryService, name: str, color_index: int | None, handle: str | None) -> str:
    try:
        spk_id = memory.create_named_speaker(name, handle=handle)
    except HANDLE_ERRORS as exc:
        raise handle_refusal(exc, memory)
    if color_index is not None:
        memory.set_color(spk_id, color_index)
    return spk_id


def _check_uuid(value: str, field: str) -> None:
    try:
        _uuid.UUID(value, version=4)
    except ValueError:
        raise HTTPException(status_code=400, detail=f"{field} must be a valid UUID4")


def _check_known_speaker(memory: SpeakerMemoryService, speaker_id: str) -> None:
    _check_uuid(speaker_id, "speaker_id")
    # A named speaker may have no voice profile yet (its segments were too short)
    if speaker_id not in memory.speaker_ids():
        raise HTTPException(status_code=400, detail="speaker_id not found in known speakers")


def _delete_owned_recording(audio_file: str, storage: TranscriptStorageService) -> None:
    """Delete a live recording once no transcript references it.

    Only files directly owned by the app (inside RECORDINGS_DIR) are removed;
    imported audio elsewhere on disk is never touched. A symlink is removed
    as a link, its target is kept.
    """
    if not audio_file or storage.count_by_audio_file(audio_file) > 0:
        return
    path = Path(audio_file)
    recordings = Path(config.RECORDINGS_DIR).resolve()
    # Resolve the parent only, so a symlink itself is judged by where it lives.
    parent = Path(os.path.abspath(path.parent)).resolve()
    if parent != recordings and recordings not in parent.parents:
        return
    try:
        (parent / path.name).unlink()
        log.info(f"Deleted recording {audio_file}")
    except FileNotFoundError:
        pass
    except OSError as e:
        log.warning(f"Could not delete recording {audio_file}: {e}")
    discard_levels(parent / path.name)


@router.get("", response_model=list[TranscriptListItem])
def list_transcripts(storage: TranscriptStorageService = Depends(get_storage_service)):
    return [
        TranscriptListItem(
            id=row["id"],
            title=row["title"],
            created_at=row["created_at"],
            started_at=row["started_at"],
            ended_at=row["ended_at"],
            status=row["status"],
            opened=row["opened"],
            pinned=row["pinned"],
            has_note=row["has_note"],
            edited_segments=row["edited_segments"],
            event_title=row.get("event_title"),
            speakers=row.get("speakers", []),
            diarized=row["diarized"],
            has_speech=row["has_speech"],
            language=row["language"],
            section=row.get("section", ""),
            duration=row.get("duration", ""),
        )
        for row in storage.list_all()
    ]


@router.get("/{transcript_id}", response_model=TranscriptResponse)
def get_transcript(
    transcript_id: int,
    storage: TranscriptStorageService = Depends(get_storage_service),
):
    try:
        t = storage.load(transcript_id, with_embeddings=False)
    except ValueError:
        raise HTTPException(status_code=404, detail="Transcript not found")
    meta = storage.recording_meta(transcript_id) or {}
    return TranscriptResponse(
        id=t.db_id,
        audio_path=t.audio_path,
        language=t.language,
        status=t.status,
        title=t.title,
        diarized=t.diarized,
        started_at=meta.get("started_at"),
        ended_at=meta.get("ended_at"),
        event=storage.get_event(transcript_id),
        segments=[
            SegmentResponse(
                start=s.start,
                end=s.end,
                text=s.text,
                speaker_raw=s.speaker_raw,
                speaker_resolved=s.speaker_resolved,
                unassigned=s.unassigned,
                speaker_edited=s.speaker_edited,
                text_edited=s.text_edited,
            )
            for s in t.segments
        ],
    )


@router.put("/{transcript_id}/event", response_model=RecordingEvent,
            responses={404: {"description": "No such transcript"},
                       409: {"description": "The event is not among the cached events (any more)"}})
def link_event(transcript_id: int, body: RecordingEventRequest, links=Depends(get_event_link_service)):
    """Link the recording to a cached calendar event (GET /calendars/events),
    in place of the one it had: Link to event and Change event. The recording
    keeps a snapshot of the event; its title stays as it is."""
    from app.services.event_link_service import EventNotCached, RecordingNotFound
    try:
        return links.link(transcript_id, body.calendar_id, body.uid, body.start)
    except RecordingNotFound:
        raise HTTPException(status_code=404, detail="Transcript not found")
    except EventNotCached:
        raise HTTPException(status_code=409, detail="The event is not in the calendars any more")
    except ValueError:
        raise HTTPException(status_code=422, detail="start: an ISO 8601 time with its offset")


@router.delete("/{transcript_id}/event", status_code=204, responses={404: {"description": "No such transcript"}})
def unlink_event(transcript_id: int, links=Depends(get_event_link_service)):
    """Unlink the recording from its calendar event; nothing links it again on its own."""
    from app.services.event_link_service import RecordingNotFound
    try:
        links.unlink(transcript_id)
    except RecordingNotFound:
        raise HTTPException(status_code=404, detail="Transcript not found")


@router.get(
    "/{transcript_id}/audio",
    response_class=FileResponse,
    responses={200: {"content": {"audio/*": {}}}, 404: {"description": "No such transcript, or its audio file is gone"}},
)
def get_transcript_audio(
    transcript_id: int,
    storage: TranscriptStorageService = Depends(get_storage_service),
):
    """The audio file of a recording, with Range requests for seeking. The path
    comes from the database only."""
    try:
        audio_path = storage.audio_file(transcript_id)
    except ValueError:
        raise HTTPException(status_code=404, detail="Transcript not found")
    if not audio_path or not os.path.isfile(audio_path):
        raise HTTPException(status_code=404, detail="Audio file not found")
    return FileResponse(audio_path)


@router.get(
    "/{transcript_id}/audio/mp3",
    response_class=FileResponse,
    responses={
        200: {"content": {"audio/mpeg": {}}},
        404: {"description": "No such transcript, or its audio file is gone"},
        500: {"description": "The audio could not be encoded, or the encoding stopped making progress"},
    },
)
def get_transcript_audio_mp3(
    transcript_id: int,
    storage: TranscriptStorageService = Depends(get_storage_service),
):
    """The audio of a recording as an mp3, for Export: an mp3 as it is, anything
    else encoded with ffmpeg into a temporary file that is deleted once sent.
    ffmpeg making no progress for a minute is stopped. Nothing is written to
    the recordings directory."""
    try:
        audio_path = storage.audio_file(transcript_id)
    except ValueError:
        raise HTTPException(status_code=404, detail="Transcript not found")
    if not audio_path or not os.path.isfile(audio_path):
        raise HTTPException(status_code=404, detail="Audio file not found")
    try:
        mp3 = audio_export.mp3_of(audio_path)
    except audio_export.AudioExportStalled as e:
        log.warning(f"mp3 of transcript {transcript_id}: {e}")
        raise HTTPException(status_code=500, detail="Encoding the audio stopped making progress")
    except audio_export.AudioExportError as e:
        log.warning(f"mp3 of transcript {transcript_id}: {e}")
        raise HTTPException(status_code=500, detail="Could not encode the audio")
    cleanup = BackgroundTask(Path(mp3.path).unlink, missing_ok=True) if mp3.temporary else None
    return FileResponse(mp3.path, media_type="audio/mpeg", background=cleanup)


@router.get(
    "/{transcript_id}/waveform",
    response_model=WaveformResponse,
    responses={
        404: {"description": "No such transcript, or its audio file is gone"},
        500: {"description": "The audio could not be read"},
    },
)
def get_transcript_waveform(
    transcript_id: int,
    bars: int = Query(ge=1, le=2000),
    start: float = Query(0, ge=0),
    end: float | None = Query(None, gt=0, description="Seconds; the end of the audio by default"),
    storage: TranscriptStorageService = Depends(get_storage_service),
):
    """Heights for the player's waveform: bars evenly over [start, end) of the
    recording, on the scale of the whole recording. The loudness is worked out
    with ffmpeg on the first request (or after transcription) and cached next to
    the audio."""
    if end is not None and end <= start:
        raise HTTPException(status_code=422, detail="end must be after start")
    try:
        audio_path = storage.audio_file(transcript_id)
    except ValueError:
        raise HTTPException(status_code=404, detail="Transcript not found")
    if not audio_path or not os.path.isfile(audio_path):
        raise HTTPException(status_code=404, detail="Audio file not found")
    try:
        db = ensure_levels(audio_path, config.RECORDINGS_DIR)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Audio file not found")
    except WaveformError as e:
        log.warning(f"Waveform of transcript {transcript_id}: {e}")
        raise HTTPException(status_code=500, detail="Could not read the audio")
    if end is None:
        end = max(len(db) / WINDOWS_PER_SECOND, start + 1 / WINDOWS_PER_SECOND)
    return WaveformResponse(levels=bar_levels(db, bars, start, end))


@router.get("/{transcript_id}/speaker-candidates", response_model=dict[str, UnknownSpeakerCandidates])
def get_speaker_candidates(
    transcript_id: int,
    storage: TranscriptStorageService = Depends(get_storage_service),
    memory: SpeakerMemoryService = Depends(get_memory_service),
):
    """For each speaker without a name in the transcript, and each possible match
    (recognized with a low similarity, not confirmed yet): the known speakers with
    the closest voice and a clip to hear it. Reads speaker memory only."""
    try:
        t = storage.load(transcript_id, with_embeddings=False)
    except ValueError:
        raise HTTPException(status_code=404, detail="Transcript not found")

    with memory.lock:  # a request may be adding a profile meanwhile
        names = {
            spk_id: memory.get_name(spk_id)
            for spk_id in memory.known_speakers
            if memory.get_name(spk_id) is not None
        }
        profiles = {spk_id: memory.known_speakers[spk_id] for spk_id in names}

    matches = storage.speaker_matches(transcript_id)
    speakers = dict.fromkeys(effective_speaker(seg) for seg in t.segments)
    result = {}
    for spk_id in speakers:
        # Unassigned segments may mix several voices — nothing to compare.
        if not spk_id or spk_id == UNASSIGNED:
            continue
        possible = spk_id in names and is_possible_match(matches.get(spk_id))
        if memory.get_name(spk_id) is not None and not possible:
            continue
        rows = storage.speaker_segments(spk_id, transcript_id)
        turns = storage.get_embeddings_grouped_by_transcript(spk_id, with_durations=True, transcript_id=transcript_id)
        owned = turns.get(transcript_id, [])
        voice = voice_centroid([e for e, _ in owned], [d for _, d in owned])
        sample = pick_voice_sample(rows, voice, os.path.isfile)
        if possible:
            candidates = possible_match_candidates(voice, spk_id, matches[spk_id]["score"], profiles, names)
        else:
            candidates = rank_candidates(voice, profiles, names) if voice is not None else []
        result[spk_id] = UnknownSpeakerCandidates(
            candidates=[SpeakerCandidate(**c) for c in candidates],
            clip=VoiceClip(start=sample["start"], end=sample["end"], text=sample["text"]) if sample else None,
            possible_match=possible,
        )
    return result


def _set_confirmed(
    transcript_id: int, speaker_id: str, confirmed: bool,
    storage: TranscriptStorageService, memory: SpeakerMemoryService, queue: TranscriptionQueue,
) -> None:
    _refuse_if_busy(queue, transcript_id)
    if not CommitService(memory, storage).confirm_match(transcript_id, speaker_id, confirmed):
        raise HTTPException(status_code=404, detail="No recognized speaker to confirm")


@router.post("/{transcript_id}/possible-matches/{speaker_id}/confirmed", status_code=204, responses=_BUSY)
def confirm_possible_match(
    transcript_id: int,
    speaker_id: str,
    storage: TranscriptStorageService = Depends(get_storage_service),
    memory: SpeakerMemoryService = Depends(get_memory_service),
    queue: TranscriptionQueue = Depends(get_transcription_queue),
):
    """The user says the speaker recognized here is the right one: they leave the
    review of this transcript, and the recording joins their voice profile."""
    _set_confirmed(transcript_id, speaker_id, True, storage, memory, queue)


@router.delete("/{transcript_id}/possible-matches/{speaker_id}/confirmed", status_code=204, responses=_BUSY)
def unconfirm_possible_match(
    transcript_id: int,
    speaker_id: str,
    storage: TranscriptStorageService = Depends(get_storage_service),
    memory: SpeakerMemoryService = Depends(get_memory_service),
    queue: TranscriptionQueue = Depends(get_transcription_queue),
):
    """Undo of a confirmation: the speaker waits for review again, and the
    recording leaves their voice profile."""
    _set_confirmed(transcript_id, speaker_id, False, storage, memory, queue)


@router.patch("/{transcript_id}", status_code=204)
def update_transcript(
    transcript_id: int,
    body: TranscriptUpdateRequest,
    storage: TranscriptStorageService = Depends(get_storage_service),
):
    """Edit transcript metadata (title). Speakers and segments are untouched."""
    if not storage.update_title(transcript_id, body.title):
        raise HTTPException(status_code=404, detail="Transcript not found")


@router.post("/{transcript_id}/opened", status_code=204)
def mark_transcript_opened(
    transcript_id: int,
    storage: TranscriptStorageService = Depends(get_storage_service),
):
    """The user opened the transcript. Only this flag changes; GET /transcripts/{id}
    leaves it alone, so repeated loads do not set it."""
    if not storage.mark_opened(transcript_id):
        raise HTTPException(status_code=404, detail="Transcript not found")


@router.post("/opened", status_code=204)
def set_transcripts_opened(
    body: TranscriptsOpenedRequest,
    storage: TranscriptStorageService = Depends(get_storage_service),
):
    """Mark several transcripts as opened or not, as Mark as read and Mark as
    unread do for one. Ids that are not there are skipped. Only this flag changes."""
    storage.set_opened_many(list(dict.fromkeys(body.ids)), body.opened)


@router.post("/pinned", status_code=204)
def set_transcripts_pinned(
    body: TranscriptsPinnedRequest,
    storage: TranscriptStorageService = Depends(get_storage_service),
):
    """Pin several transcripts or take their pins away. Newly pinned ones go on
    top of Pinned in the order given; one pinned already keeps its place. Ids
    that are not there are skipped. Only the pins change."""
    storage.set_pinned_many(list(dict.fromkeys(body.ids)), body.pinned)


@router.put("/pinned/order", status_code=204, responses={409: {"model": RefusalResponse}})
def set_pin_order(
    body: PinOrderRequest,
    storage: TranscriptStorageService = Depends(get_storage_service),
):
    """The order of Pinned, top first: every pinned transcript once. A list that
    is not exactly those pinned now is refused with pin_order_stale."""
    try:
        storage.set_pin_order(body.ids)
    except PinOrderStale as exc:
        raise Refusal("pin_order_stale", str(exc), status_code=409) from exc


@router.delete("/{transcript_id}/opened", status_code=204)
def mark_transcript_unopened(
    transcript_id: int,
    storage: TranscriptStorageService = Depends(get_storage_service),
):
    """The user marked the transcript unread: it is listed as not opened until
    POST /transcripts/{id}/opened. Only this flag changes."""
    if not storage.mark_unopened(transcript_id):
        raise HTTPException(status_code=404, detail="Transcript not found")


_NOTE_CONFLICT = {409: {"model": NoteConflictResponse, "description": "The note is no longer at the version sent"}}


def _note_conflict(conflict: NoteVersionConflict) -> Refusal:
    return Refusal("note_version_conflict", "The note changed since this version: read it again",
                   status_code=409, extra={"version": conflict.current})


@router.get("/{transcript_id}/note", response_model=NoteResponse)
def get_note(
    transcript_id: int,
    storage: TranscriptStorageService = Depends(get_storage_service),
):
    """The note of the recording; content and version are null when it has none."""
    if not storage.exists(transcript_id):
        raise HTTPException(status_code=404, detail="Transcript not found")
    return storage.get_note(transcript_id) or NoteResponse(content=None, updated_at=None, version=None, writer=None)


@router.put("/{transcript_id}/note", response_model=NoteSaved, responses=_NOTE_CONFLICT)
def save_note(
    transcript_id: int,
    body: NoteRequest,
    storage: TranscriptStorageService = Depends(get_storage_service),
):
    """Store the note of the recording as the editor's document, replacing the
    one it had. An empty note is deleted by the UI rather than saved. With
    version (null: no note), a note that has changed since is not overwritten: 409."""
    expected = body.version if "version" in body.model_fields_set else ANY_VERSION
    writer = body.writer.model_dump() if body.writer else None
    try:
        saved = storage.save_note(transcript_id, body.content, expected=expected, writer=writer)
    except NoteVersionConflict as conflict:
        raise _note_conflict(conflict)
    if saved is None:
        raise HTTPException(status_code=404, detail="Transcript not found")
    return saved


@router.delete("/{transcript_id}/note", status_code=204, responses=_NOTE_CONFLICT)
def delete_note(
    transcript_id: int,
    version: int | None = Query(default=None, description="The version the deletion was decided on; left out, not checked"),
    writer_kind: NoteWriterKind = Query(default="api"),
    writer_name: str | None = Query(default=None, max_length=200),
    storage: TranscriptStorageService = Depends(get_storage_service),
):
    """The recording no longer has a note. Deleting a note it does not have is fine."""
    if not storage.exists(transcript_id):
        raise HTTPException(status_code=404, detail="Transcript not found")
    try:
        storage.delete_note(transcript_id, expected=ANY_VERSION if version is None else version,
                            writer={"kind": writer_kind, "name": writer_name})
    except NoteVersionConflict as conflict:
        raise _note_conflict(conflict)


def _delete_transcripts(transcripts, storage: TranscriptStorageService, memory: SpeakerMemoryService) -> None:
    """Delete loaded transcripts in one transaction, then recompute each speaker
    they had once (I4) and delete recordings of the app no transcript uses now."""
    storage.delete_many([t.db_id for t in transcripts])
    _recompute_after_delete({effective_speaker(s) for t in transcripts for s in t.segments}, memory, storage)
    for audio_path in dict.fromkeys(t.audio_path for t in transcripts):
        _delete_owned_recording(audio_path, storage)


@router.delete("/{transcript_id}", status_code=204)
def delete_transcript(
    transcript_id: int,
    storage: TranscriptStorageService = Depends(get_storage_service),
    memory: SpeakerMemoryService = Depends(get_memory_service),
    queue: TranscriptionQueue = Depends(get_transcription_queue),
):
    """Its job goes first (a running one is stopped), keeping the audio for the
    recording, which then takes it along as always."""
    t = _load(storage, transcript_id)
    queue.delete_for_transcript(transcript_id)
    _delete_transcripts([t], storage, memory)


@router.post("/delete", status_code=204)
def delete_transcripts(
    body: TranscriptIdsRequest,
    storage: TranscriptStorageService = Depends(get_storage_service),
    memory: SpeakerMemoryService = Depends(get_memory_service),
    queue: TranscriptionQueue = Depends(get_transcription_queue),
):
    """Delete several transcripts at once, all or none. An id that is not there
    counts as already deleted. Their jobs go first, as for one."""
    transcripts = []
    for transcript_id in dict.fromkeys(body.ids):
        try:
            transcripts.append(storage.load(transcript_id, with_embeddings=False))
        except ValueError:
            pass
    for t in transcripts:
        queue.delete_for_transcript(t.db_id)
    if transcripts:
        _delete_transcripts(transcripts, storage, memory)


@router.post(
    "/{transcript_id}/speaker-assignments", response_model=SpeakerAssignmentResponse,
    responses={400: {"model": RefusalResponse}, 409: {"model": RefusalResponse}},
)
def assign_speaker(
    transcript_id: int,
    body: SpeakerAssignmentRequest,
    storage: TranscriptStorageService = Depends(get_storage_service),
    memory: SpeakerMemoryService = Depends(get_memory_service),
    queue: TranscriptionQueue = Depends(get_transcription_queue),
):
    """Give the listed segments one speaker, all or none. Nothing is created
    until the request is known to be good."""
    if (body.speaker_id is None) == (body.speaker_name is None):
        raise HTTPException(status_code=400, detail="Provide exactly one of speaker_id or speaker_name")
    _check_new_speaker_color(body.color_index, body.speaker_name is not None)
    if body.speaker_handle is not None and body.speaker_name is None:
        raise HTTPException(status_code=400, detail="speaker_handle is only allowed when creating a speaker by name")
    try:
        t = storage.load(transcript_id, with_embeddings=False)
    except ValueError:
        raise HTTPException(status_code=404, detail="Transcript not found")
    if not t.diarized:
        raise Refusal("transcript_not_diarized", "This recording was transcribed without speakers.", status_code=409)
    _refuse_if_busy(queue, transcript_id)
    by_start = {seg.start: seg for seg in t.segments}
    if any(start not in by_start for start in body.segment_starts):
        raise HTTPException(status_code=404, detail="Segment not found")
    if body.speaker_id is not None:
        _check_known_speaker(memory, body.speaker_id)
    email = None
    if body.speaker_email is not None:
        # Checked before anything changes: a new speaker has no id yet, so any owner is another.
        try:
            [email] = memory.check_emails(body.speaker_id or "", [body.speaker_email],
                                          named=True if body.speaker_id is None else None)
        except EMAIL_ERRORS as exc:
            raise email_refusal(exc, memory)
    if body.speaker_id is not None:
        to_spk_id = body.speaker_id
    else:
        to_spk_id = _create_speaker(memory, body.speaker_name, body.color_index, body.speaker_handle)
    email_added = False
    if email is not None:
        try:
            email_added = memory.add_email(to_spk_id, email)
        except EMAIL_ERRORS as exc:  # taken meanwhile: a speaker just made for it goes again
            if body.speaker_id is None:
                memory.remove_speaker(to_spk_id)
            raise email_refusal(exc, memory)
    segments = [by_start[start] for start in body.segment_starts]
    storage.set_segments_speaker(transcript_id, [(seg.start, seg.end) for seg in segments], to_spk_id)
    commit_svc = CommitService(memory, storage)
    commit_svc.commit_speaker(to_spk_id)
    for from_spk_id in {effective_speaker(seg) for seg in segments} - {to_spk_id}:
        commit_svc.release_speaker(from_spk_id, transcript_id)
    return SpeakerAssignmentResponse(speaker_id=to_spk_id, email_added=email_added,
                                     edited_segment_starts=[seg.start for seg in segments if seg.speaker_edited])


@router.post("/{transcript_id}/speaker-assignments/undo", status_code=204, responses={409: {"model": RefusalResponse}})
def undo_speaker_assignment(
    transcript_id: int,
    body: SpeakerAssignmentUndoRequest,
    storage: TranscriptStorageService = Depends(get_storage_service),
    memory: SpeakerMemoryService = Depends(get_memory_service),
    queue: TranscriptionQueue = Depends(get_transcription_queue),
):
    """A segment deleted since the assignment has nothing to go back to and is skipped."""
    if body.speaker_id != UNASSIGNED:
        _check_uuid(body.speaker_id, "speaker_id")
    if body.created_speaker_id is not None:
        _check_uuid(body.created_speaker_id, "created_speaker_id")
    try:
        t = storage.load(transcript_id, with_embeddings=False)
    except ValueError:
        raise HTTPException(status_code=404, detail="Transcript not found")
    if not t.diarized:
        raise Refusal("transcript_not_diarized", "This recording was transcribed without speakers.", status_code=409)
    _refuse_if_busy(queue, transcript_id)
    starts = set(body.segment_starts)
    segments = [seg for seg in t.segments if seg.start in starts]
    holders = {effective_speaker(seg) for seg in segments}
    CommitService(memory, storage).undo_assignment(
        transcript_id,
        [(seg.start, seg.end) for seg in segments],
        body.speaker_id,
        holders,
        body.created_speaker_id,
        edited=set(body.edited_segment_starts),
    )
    # The address the assignment gave goes back too, only from whoever got the segments.
    if body.added_email is not None:
        owner = memory.speaker_by_email(body.added_email)
        if owner is not None and owner in holders - {body.speaker_id}:
            memory.remove_email(owner, body.added_email)


@router.patch("/{transcript_id}/segments/{start}/text", status_code=204, responses=_BUSY)
def update_segment_text(
    transcript_id: int,
    start: float,
    body: SegmentTextRequest,
    storage: TranscriptStorageService = Depends(get_storage_service),
    queue: TranscriptionQueue = Depends(get_transcription_queue),
):
    t = _load(storage, transcript_id)
    _refuse_if_busy(queue, transcript_id)
    seg = next((s for s in t.segments if s.start == start), None)
    if seg is None:
        raise HTTPException(status_code=404, detail="Segment not found")
    storage.update_segment_text(transcript_id, start, seg.end, body.text)


@router.delete("/{transcript_id}/segments/{start}", status_code=204, responses=_BUSY)
def delete_segment(
    transcript_id: int,
    start: float,
    storage: TranscriptStorageService = Depends(get_storage_service),
    memory: SpeakerMemoryService = Depends(get_memory_service),
    queue: TranscriptionQueue = Depends(get_transcription_queue),
):
    t = _load(storage, transcript_id)
    _refuse_if_busy(queue, transcript_id)
    seg = next((s for s in t.segments if s.start == start), None)
    if seg is None:
        raise HTTPException(status_code=404, detail="Segment not found")
    storage.delete_segment(transcript_id, start, seg.end)
    _recompute_after_delete({effective_speaker(seg)}, memory, storage)


# ── Highlights ───────────────────────────────────────────────────────────────

def _require_transcript(storage: TranscriptStorageService, transcript_id: int) -> None:
    if not storage.exists(transcript_id):
        raise HTTPException(status_code=404, detail="Transcript not found")


def _ends(body: HighlightRangeRequest):
    return (body.from_.segment_start, body.from_.word), (body.to.segment_start, body.to.word)


@router.get("/{transcript_id}/highlights", response_model=list[HighlightResponse])
def list_highlights(transcript_id: int, storage: TranscriptStorageService = Depends(get_storage_service)):
    """The highlights of the transcript in reading order."""
    _require_transcript(storage, transcript_id)
    return storage.highlights(transcript_id)


@router.post("/{transcript_id}/highlights", response_model=HighlightAdded, responses=_BUSY)
def add_highlight(
    transcript_id: int,
    body: HighlightRangeRequest,
    storage: TranscriptStorageService = Depends(get_storage_service),
    queue: TranscriptionQueue = Depends(get_transcription_queue),
):
    """Highlight the words, merging the highlights they touch or overlap."""
    _require_transcript(storage, transcript_id)
    _refuse_if_busy(queue, transcript_id)
    try:
        highlights, kept = storage.add_highlight(transcript_id, *_ends(body))
    except HighlightRefused as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    return {"id": kept, "highlights": highlights}


@router.post("/{transcript_id}/highlights/remove", response_model=list[HighlightResponse], responses=_BUSY)
def remove_highlight_words(
    transcript_id: int,
    body: HighlightRangeRequest,
    storage: TranscriptStorageService = Depends(get_storage_service),
    queue: TranscriptionQueue = Depends(get_transcription_queue),
):
    """Take the words out of the highlights: what is left of one keeps its
    comment in its first part."""
    _require_transcript(storage, transcript_id)
    _refuse_if_busy(queue, transcript_id)
    try:
        return storage.remove_highlight_words(transcript_id, *_ends(body))
    except HighlightRefused as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.patch("/{transcript_id}/highlights/{highlight_id}", status_code=204, responses=_BUSY)
def set_highlight_comment(
    transcript_id: int,
    highlight_id: int,
    body: HighlightCommentRequest,
    storage: TranscriptStorageService = Depends(get_storage_service),
    queue: TranscriptionQueue = Depends(get_transcription_queue),
):
    _require_transcript(storage, transcript_id)
    _refuse_if_busy(queue, transcript_id)
    if not storage.set_highlight_comment(transcript_id, highlight_id, body.comment):
        raise HTTPException(status_code=404, detail="Highlight not found")


@router.delete("/{transcript_id}/highlights/{highlight_id}", status_code=204, responses=_BUSY)
def delete_highlight(
    transcript_id: int,
    highlight_id: int,
    storage: TranscriptStorageService = Depends(get_storage_service),
    queue: TranscriptionQueue = Depends(get_transcription_queue),
):
    """The highlight and its comment."""
    _require_transcript(storage, transcript_id)
    _refuse_if_busy(queue, transcript_id)
    if not storage.delete_highlight(transcript_id, highlight_id):
        raise HTTPException(status_code=404, detail="Highlight not found")


# ── Transcribe again, identify speakers ──────────────────────────────────────

def _shown_title(t) -> str:
    return t.title or Path(t.audio_path).stem


def _job_over(t, transcript_id: int, named: bool, **job) -> dict:
    """add()'s arguments for a job over the recording, refused without its audio.
    Named, the refusal says which recording, for one of several."""
    if not os.path.isfile(t.audio_path):
        message = (f'The audio of "{_shown_title(t)}" could not be found.' if named
                   else "The audio of this recording could not be found.")
        raise Refusal("audio_not_found", message)
    return dict(audio_path=t.audio_path, title=_shown_title(t), transcript_id=transcript_id, **job)


def _queue_all(queue: TranscriptionQueue, jobs: list[dict], titles: dict[int, str] | None = None) -> list[dict]:
    try:
        return queue.add_many(jobs)
    except TranscriptBusy as busy:
        message = (f'"{titles[busy.args[0]]}" is in the transcription queue already.' if titles
                   else "This recording is in the transcription queue already.")
        raise Refusal("transcript_busy", message, status_code=409)


def _load_all(storage: TranscriptStorageService, ids: list[int]) -> list:
    """The recordings of a request for several, in its order, once each: 404 if one is not there."""
    return [_load(storage, transcript_id) for transcript_id in dict.fromkeys(ids)]


def _identify_language(t, named: bool) -> str:
    """The language a recording without speakers is aligned in to find them."""
    title = f'"{_shown_title(t)}"' if named else "this recording"
    if t.diarized:
        raise Refusal("transcript_already_diarized",
                      f"Speakers of {title} were identified already.", status_code=409)
    language = t.language if t.language and t.language != "unknown" else None
    if language is None or not t.segments:
        raise Refusal("transcript_without_language",
                      f"{title[0].upper()}{title[1:]} has no speech to identify speakers in.", status_code=409)
    return language


@router.post("/{transcript_id}/transcribe-again", response_model=QueueJob,
             responses={400: {"model": RefusalResponse}, 409: {"model": RefusalResponse}})
def transcribe_again(
    transcript_id: int,
    body: TranscribeAgainRequest,
    storage: TranscriptStorageService = Depends(get_storage_service),
    queue: TranscriptionQueue = Depends(get_transcription_queue),
):
    """Queue the recording to be transcribed again: when the job is done its
    segments are replaced (text edits and speaker corrections go), its title,
    note and id stay."""
    t = _load(storage, transcript_id)
    whisper_model = body.whisper_model or WHISPER_MODEL
    language = job_language(body.language)
    require_models(whisper_model, language, check_diarize=body.diarize)
    job = _job_over(t, transcript_id, False, whisper_model=whisper_model, language=language,
                    diarize=body.diarize, kind="transcribe_again")
    return _queue_all(queue, [job])[0]


@router.post("/transcribe-again", response_model=list[QueueJob],
             responses={400: {"model": RefusalResponse}, 409: {"model": RefusalResponse}})
def transcribe_again_many(
    body: TranscribeAgainManyRequest,
    storage: TranscriptStorageService = Depends(get_storage_service),
    queue: TranscriptionQueue = Depends(get_transcription_queue),
):
    """Queue several recordings to be transcribed again with the same settings,
    in the order given: all or none. A refusal names the recording it is about."""
    whisper_model = body.whisper_model or WHISPER_MODEL
    language = job_language(body.language)
    require_models(whisper_model, language, check_diarize=body.diarize)
    transcripts = _load_all(storage, body.ids)
    jobs = [_job_over(t, t.db_id, True, whisper_model=whisper_model, language=language,
                      diarize=body.diarize, kind="transcribe_again") for t in transcripts]
    return _queue_all(queue, jobs, {t.db_id: _shown_title(t) for t in transcripts})


@router.post("/{transcript_id}/identify-speakers", response_model=QueueJob,
             responses={400: {"model": RefusalResponse}, 409: {"model": RefusalResponse}})
def identify_speakers(
    transcript_id: int,
    storage: TranscriptStorageService = Depends(get_storage_service),
    queue: TranscriptionQueue = Depends(get_transcription_queue),
):
    """Queue a recording transcribed without speakers to have them identified:
    its own text is aligned again in its language, then diarized; no Whisper
    runs and the text stays."""
    t = _load(storage, transcript_id)
    language = _identify_language(t, False)
    require_models(None, language, check_diarize=True)
    job = _job_over(t, transcript_id, False, whisper_model="", language=language,
                    diarize=True, kind="identify_speakers")
    return _queue_all(queue, [job])[0]


@router.post("/identify-speakers", response_model=list[QueueJob],
             responses={400: {"model": RefusalResponse}, 409: {"model": RefusalResponse}})
def identify_speakers_many(
    body: TranscriptIdsRequest,
    storage: TranscriptStorageService = Depends(get_storage_service),
    queue: TranscriptionQueue = Depends(get_transcription_queue),
):
    """Queue several recordings without speakers to have them identified, in
    the order given: all or none. A refusal names the recording it is about."""
    transcripts = _load_all(storage, body.ids)
    languages = [_identify_language(t, True) for t in transcripts]
    for language in dict.fromkeys(languages):
        require_models(None, language, check_diarize=True)
    jobs = [_job_over(t, t.db_id, True, whisper_model="", language=language,
                      diarize=True, kind="identify_speakers") for t, language in zip(transcripts, languages)]
    return _queue_all(queue, jobs, {t.db_id: _shown_title(t) for t in transcripts})
