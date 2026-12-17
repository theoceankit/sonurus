import json

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator


class ResponseModel(BaseModel):
    """A field with a default is still always in the response, so the schema
    the UI's types come from lists it as required."""
    model_config = ConfigDict(json_schema_serialization_defaults_required=True)


class SegmentResponse(ResponseModel):
    start: float
    end: float
    text: str
    speaker_raw: str
    speaker_resolved: str | None
    unassigned: bool = False
    # The user set this segment's speaker; changed its text from what the job
    # wrote. Corrections made before the app kept them count as unedited.
    speaker_edited: bool = False
    text_edited: bool = False


class TranscriptListItem(BaseModel):
    id: int
    title: str
    # The recording's date: when a live recording started, otherwise when its
    # transcript was saved.
    created_at: str
    # When a live recording started and was stopped, local time with its UTC
    # offset; null for an import and for recordings made before they were kept.
    started_at: str | None = None
    ended_at: str | None = None
    status: str
    # False until the user opens the transcript: the UI marks it as new.
    opened: bool
    # The place in Pinned, the smallest on top; null when not pinned.
    pinned: int | None = None
    # The recording has a note; the delete dialog says it goes too.
    has_note: bool
    # How many segments the user corrected (speaker_edited or text_edited):
    # Transcribe again says they go.
    edited_segments: int = 0
    # The title of the calendar event the recording is linked to, or null.
    event_title: str | None = None
    speakers: list[str]
    # False: transcribed without looking for speakers.
    diarized: bool
    # The recording has segments: there is speech to identify speakers in.
    has_speech: bool
    # As in GET /transcripts/{id}: what Identify speakers aligns the text in.
    language: str
    section: str
    duration: str


class TranscriptResponse(ResponseModel):
    id: int
    audio_path: str
    language: str
    status: str
    title: str | None = None
    # False: transcribed without looking for speakers.
    diarized: bool
    # As in the list: when a live recording started and was stopped, or null.
    started_at: str | None = None
    ended_at: str | None = None
    # The calendar event the recording is linked to, or null.
    event: "RecordingEvent | None" = None
    segments: list[SegmentResponse]


# What a note may weigh as JSON: far more than a meeting's minutes ever need.
NOTE_MAX_BYTES = 1_000_000


NoteWriterKind = Literal["editor", "mcp", "api"]


class NoteWriter(BaseModel):
    """Who wrote a note: the app's editor, an agent through MCP or anything else
    through the API; name says which one where it is known, such as "Claude Code"."""
    kind: NoteWriterKind
    name: str | None = Field(default=None, max_length=200)


class NoteWriterResponse(ResponseModel):
    kind: NoteWriterKind
    name: str | None


class NoteResponse(ResponseModel):
    # The editor's document (Tiptap JSON), or null when the recording has no note.
    content: dict | None
    updated_at: str | None
    # Changes with every write; a writer sends it back to refuse a stale write.
    # null without a note.
    version: int | None
    # Who wrote it last; null without a note or for a note older than writers.
    writer: NoteWriterResponse | None


class NoteRequest(BaseModel):
    content: dict
    # The version the change was made from; null: there was no note. Left out,
    # the note is written whatever it is now.
    version: int | None = None
    writer: NoteWriter | None = None

    @field_validator('content')
    @classmethod
    def check_document(cls, v):
        if v.get('type') != 'doc':
            raise ValueError('content must be an editor document of type "doc"')
        if len(json.dumps(v, ensure_ascii=False).encode('utf-8')) > NOTE_MAX_BYTES:
            raise ValueError(f'the note is over {NOTE_MAX_BYTES} bytes')
        return v


class NoteSaved(ResponseModel):
    version: int
    updated_at: str


class NoteConflictResponse(BaseModel):
    """409 of a note write from a version the note no longer has."""
    detail: str
    code: Literal["note_version_conflict"]
    # The version the note has now; null when it has none.
    version: int | None


class TranscriptIdsRequest(BaseModel):
    """Several recordings at once, such as those selected in the sidebar."""
    ids: list[int] = Field(min_length=1, max_length=10000)


class TranscriptsOpenedRequest(TranscriptIdsRequest):
    opened: bool


class TranscriptsPinnedRequest(TranscriptIdsRequest):
    pinned: bool


class PinOrderRequest(BaseModel):
    """Every pinned recording, top first."""
    ids: list[int] = Field(max_length=10000)


class TranscriptUpdateRequest(BaseModel):
    title: str = Field(min_length=1, max_length=200)

    @field_validator('title', mode='before')
    @classmethod
    def strip_title(cls, v):
        return v.strip() if isinstance(v, str) else v


class SpeakerResponse(ResponseModel):
    """A speaker in the Speakers section. name is None for unnamed speakers, and
    so is handle: only a named speaker has one. handle_manual: set by hand, so it
    stays when the name changes. photo: the file name of the speaker's photo
    (GET /speakers/{id}/photo), new with every upload; only a named speaker has one.
    emails: the speaker's email addresses, lower case and sorted; only a named
    speaker has any."""
    id: str
    name: str | None
    handle: str | None = None
    handle_manual: bool = False
    color_index: int
    photo: str | None = None
    emails: list[str] = []
    segments: int = 0
    transcripts: int = 0
    duration_sec: float = 0.0
    last_seen: str = ""


class SpeakerUpdateRequest(BaseModel):
    """At least one of name / color_index / handle / emails. handle: one set by
    hand (a leading @ and the case do not matter), or "" for the one made from
    the name. emails: every address the speaker has, replacing the list."""
    name: str | None = Field(default=None, min_length=1, max_length=128)
    color_index: int | None = None
    handle: str | None = Field(default=None, max_length=64)
    emails: list[str] | None = Field(default=None, max_length=50)

    @field_validator('name', mode='before')
    @classmethod
    def strip_name(cls, v):
        return v.strip() if isinstance(v, str) else v


class SpeakerCreateRequest(BaseModel):
    """A speaker made by name, before any recording has them. handle: one set by
    hand (a leading @ and the case do not matter); left out or "", the one made
    from the name. color_index: the palette colour, else the least used one."""
    name: str = Field(min_length=1, max_length=128)
    handle: str | None = Field(default=None, max_length=64)
    color_index: int | None = None

    @field_validator('name', mode='before')
    @classmethod
    def strip_name(cls, v):
        return v.strip() if isinstance(v, str) else v


class SpeakerDeleteResponse(BaseModel):
    segments: int
    transcripts: int


class SpeakerMergeRequest(BaseModel):
    """POST /speakers/{id}/merge: the speaker who stays."""
    into_id: str


class SpeakerMergeResponse(BaseModel):
    """The speaker who stays, as they are after the merge, and how many segments
    in how many transcripts moved to them."""
    speaker: SpeakerResponse
    segments: int
    transcripts: int


class SpeakerSampleResponse(BaseModel):
    transcript_id: int
    audio_path: str
    start: float
    end: float
    text: str


class SpeakerTranscriptItem(BaseModel):
    id: int
    title: str
    created_at: str
    segments: int
    duration_sec: float
    # Whether the recording's audio file is still on disk, so a sample can play.
    has_audio: bool


class SpeakerCandidate(ResponseModel):
    """A known speaker that a voice may be. score is cosine similarity, not below
    0. Only the first candidate can be suggested."""
    speaker_id: str
    name: str
    score: float
    suggested: bool


class VoiceClip(ResponseModel):
    """A segment of the transcript's own audio to hear an unknown voice."""
    start: float
    end: float
    text: str


class WaveformResponse(ResponseModel):
    """GET /transcripts/{id}/waveform: one height per bar, from 0 (silence) to 1
    (the loud part of the recording)."""
    levels: list[float]


class JobWaveformResponse(ResponseModel):
    """GET /queue/jobs/{id}/waveform: the player's waveform of a job's audio,
    as GET /transcripts/{id}/waveform gives it, and the audio's length."""
    levels: list[float]
    duration: float


class UnknownSpeakerCandidates(ResponseModel):
    """GET /transcripts/{id}/speaker-candidates, per speaker without a name and
    per possible match: a speaker recognized with a low similarity, to confirm,
    who comes first among the candidates. clip is null when the audio file is gone."""
    candidates: list[SpeakerCandidate]
    clip: VoiceClip | None
    possible_match: bool


RefusalCode = Literal[
    "whisper_model_missing", "whisper_model_unknown", "diarization_model_missing", "alignment_model_missing", "language_not_supported",
    "audio_not_found", "audio_not_readable", "audio_copy_failed", "job_running",
    "handle_invalid", "handle_taken", "handle_needs_name", "photo_needs_name", "merge_into_self",
    "email_invalid", "email_taken", "email_needs_name",
    "transcript_not_diarized", "note_version_conflict",
    "transcript_busy", "transcript_already_diarized", "transcript_without_language", "job_settings_fixed",
    "mic_permission_denied", "mic_permission_unanswered",
    "pin_order_stale",
]

HandleFormat = Literal["first.last", "f.last", "first.l"]


class HandleFormatBody(BaseModel):
    """How a handle is made from a name: ivan.petrov, i.petrov or ivan.p."""
    format: HandleFormat


class McpSettings(BaseModel):
    """Whether /mcp answers agents; off on a new installation."""
    enabled: bool


CalendarKind = Literal["url", "file"]


class CalendarResponse(BaseModel):
    """A calendar (GET /calendars). name is '' until the feed gives one or the
    user names it. refreshed_at: UTC ISO 8601 of the last refresh that read
    the feed, null before the first one; error: why the last refresh failed,
    null if it did not (the events of the refresh before stay). events: how
    many events are kept."""
    id: str
    kind: CalendarKind
    name: str
    refreshed_at: str | None
    error: str | None
    events: int


class CalendarCreateRequest(BaseModel):
    """POST /calendars. url: Electron keeps the address and sends the feed
    afterwards. file: feed is the text of the .ics file, read at once."""
    kind: CalendarKind
    name: str | None = None
    feed: str | None = None


class CalendarRenameRequest(BaseModel):
    name: str


class CalendarFeedRequest(BaseModel):
    """PUT /calendars/{id}/feed: the text of the feed Electron fetched, or of
    the file chosen again."""
    feed: str


class CalendarFailureRequest(BaseModel):
    """POST /calendars/{id}/failure: why Electron could not fetch the feed,
    without the address (e.g. "HTTP 404", "Could not connect")."""
    error: str


class CalendarPerson(BaseModel):
    name: str | None
    email: str | None


class CalendarEventResponse(BaseModel):
    """An event of GET /calendars/events, times in UTC ISO 8601. One row per
    occurrence of a recurring event; uid is the same for all of them."""
    calendar_id: str
    uid: str
    title: str
    start: str
    end: str
    organizer: CalendarPerson | None
    attendees: list[CalendarPerson]


class RecordingEvent(BaseModel):
    """The calendar event a recording is linked to: a snapshot taken when it
    was linked, which outlives the event, its calendar and the cache. Times in
    UTC ISO 8601; calendar_name is the calendar's name then."""
    calendar_id: str
    calendar_name: str
    uid: str
    title: str
    start: str
    end: str
    organizer: CalendarPerson | None
    attendees: list[CalendarPerson]


class RecordingEventRequest(BaseModel):
    """PUT /transcripts/{id}/event: a cached event (GET /calendars/events),
    told by its calendar, uid and start (ISO 8601 with offset: the occurrence
    of a recurring event)."""
    calendar_id: str
    uid: str
    start: str


class CalendarsChangedEvent(BaseModel):
    """WS /ws/events: a calendar was added, renamed, refreshed, failed to
    refresh or removed: the UI reads GET /calendars again."""
    type: Literal["calendars_changed"]


class HandleSuggestionResponse(BaseModel):
    handle: str


class RefusalResponse(BaseModel):
    """A refusal of the queue's job routes (400, and 409 for a job that started),
    of a speaker's handle (400, and 409 for a taken one) and of a microphone the
    system does not let record (400): a message for the user and what it is about."""
    detail: str
    code: RefusalCode


class TranscribeRequest(BaseModel):
    """POST /queue/jobs. language null or "auto" = auto-detect; no title =
    the file name without its extension. diarize false = no speakers, and
    the diarization model is not used."""
    audio_path: str
    whisper_model: str | None = None
    language: str | None = None
    title: str | None = None
    diarize: bool = True


JobKind = Literal["transcribe", "transcribe_again", "identify_speakers"]


class QueueJob(BaseModel):
    """kind: transcribe a new recording, transcribe the finished recording
    transcript_id again (replacing its transcript), or identify the speakers
    of transcript_id, transcribed without them (its text kept; whisper_model
    is empty, no Whisper runs). title: the recording's title when the job was
    made."""
    id: str
    audio_path: str
    title: str
    whisper_model: str
    language: str | None
    diarize: bool
    kind: JobKind
    transcript_id: int | None
    status: Literal["waiting", "running", "failed"]
    error: str | None
    error_code: str | None
    error_language: str | None
    created_at: str
    # When the live recording the job is made from started and was stopped,
    # local time with its UTC offset; null for an import and a job over a
    # finished recording. Its transcript keeps them.
    started_at: str | None
    ended_at: str | None
    # Made from a live recording whose light pass left text (GET /queue/jobs/{id}/live-text).
    has_live_text: bool


class RecordingSource(BaseModel):
    """A source of the live recording. on: recording now (off: muted, or not
    turned on yet); device: what it records, or will when on (null: the
    default); available: false when this computer cannot record it at all."""
    on: bool
    device: str | None
    available: bool


class LiveTranscriptionState(BaseModel):
    """The light pass of a live recording: its model loading (starting),
    making text (on), its model not downloaded (model_missing), or stopped by
    a failure (failed, with the reason). The recording goes on in every case."""
    state: Literal["starting", "on", "model_missing", "failed"]
    error: str | None


class LiveRecording(BaseModel):
    """The live recording in the queue snapshot. started_at: when its first
    track started, Unix time in seconds (null while starting). job_id: the id
    of the job it becomes once stopped. live: its light pass, null when it was
    started without one."""
    phase: Literal["starting", "live", "stopping"]
    title: str
    started_at: float | None
    job_id: str
    live: LiveTranscriptionState | None
    mic: RecordingSource
    system: RecordingSource


class JobProgressState(ResponseModel):
    """The running job: share done (0…1, never back), seconds since it
    started, about how many seconds are left (null until it can be told)."""
    fraction: float
    elapsed: float
    remaining: float | None


class QueueSnapshot(ResponseModel):
    type: Literal["snapshot"] = "snapshot"
    paused: bool
    paused_by_recording: bool
    recording: LiveRecording | None
    start_mode: Literal["auto", "manual"]
    running_job_id: str | None
    step: str | None
    progress: JobProgressState | None
    jobs: list[QueueJob]


class TextFragment(BaseModel):
    """Text Whisper made for a stretch of the audio, before alignment and
    speakers: one chunk of up to 30 s (a phrase, for the light pass of a live
    recording), in seconds of the audio."""
    start: float
    end: float
    text: str


class SkippedText(BaseModel):
    """A stretch the light pass of a live recording skipped to keep up: no
    text there."""
    start: float
    end: float
    text: Literal[""]
    skipped: Literal[True]


class JobTextOwner(BaseModel):
    """Text of a running job of the queue."""
    job_id: str


class RecordingTextOwner(BaseModel):
    """Text of the live recording, by its light pass."""
    recording: Literal[True]


class TextFragmentsEvent(BaseModel):
    """WS /ws/queue. The text of a running job as Whisper makes it, or of the
    live recording as its light pass makes it: the fragments from index `at`
    of its text. With `reset` they are its whole text: what a window that
    connects gets after the snapshot, and an empty one when the job or the
    recording ends. A fragment at an index a window already has was in the
    whole text it got: it is skipped."""
    type: Literal["text_fragments"]
    owner: JobTextOwner | RecordingTextOwner
    at: int
    fragments: list[TextFragment | SkippedText]
    reset: bool


class LiveTextResponse(BaseModel):
    """GET /queue/jobs/{id}/live-text: what the light pass of the live
    recording a job came from made while it was recorded."""
    fragments: list[TextFragment | SkippedText]


class JobDoneEvent(BaseModel):
    """WS /ws/queue. TranscriptionQueue sends these events as plain dicts;
    tests hold them to these models."""
    type: Literal["job_done"]
    job_id: str
    title: str
    transcript_id: int


class JobFailedEvent(BaseModel):
    type: Literal["job_failed"]
    job_id: str
    title: str
    error: str
    error_code: str | None
    error_language: str | None


class RecordingFailedEvent(BaseModel):
    """The recording stopped but could not be saved or queued."""
    type: Literal["recording_failed"]
    title: str
    error: str


class RecordingSourceLostEvent(BaseModel):
    """A track ended by itself (a device unplugged): the recording was
    stopped, saved and queued."""
    type: Literal["recording_source_lost"]
    source: Literal["mic", "system"]
    title: str


class RecordingSystemSilentEvent(BaseModel):
    """The recording was saved and queued, but its system audio held zeros
    only. On macOS that is also what a refused System Audio Recording
    permission gives: a hint where to allow it, not an error."""
    type: Literal["recording_system_silent"]
    title: str


class MicAppActiveEvent(BaseModel):
    """Another app has held a microphone for a while and no recording runs:
    a call may have started. Once per hold; app_id is stable across holds,
    name is null where the system does not say which app it is."""
    type: Literal["mic_app_active"]
    app_id: str
    name: str | None


class CallEndedEvent(BaseModel):
    """The live recording may have outlived its call: every other app let go
    of the microphone (mic_released), or no track had sound for a while
    (silence). The recording goes on."""
    type: Literal["call_ended"]
    reason: Literal["mic_released", "silence"]


class MicWatchResponse(BaseModel):
    """GET /audio/mic-watch: whether this system tells when another app holds
    a microphone, and whether it says which app."""
    available: bool
    names: bool


class HeartbeatEvent(BaseModel):
    type: Literal["heartbeat"]


class EventsConnectedEvent(BaseModel):
    """WS /ws/events: the first message, once the socket hears every event. What
    changed before it was missed: the UI reads again what it shows."""
    type: Literal["connected"]


class NoteChangedEvent(BaseModel):
    """WS /ws/events: a note was written or deleted (version null), by anyone."""
    type: Literal["note_changed"]
    transcript_id: int
    version: int | None
    writer: NoteWriterResponse


class TranscribeAgainRequest(BaseModel):
    """POST /transcripts/{id}/transcribe-again: as TranscribeRequest, for a
    finished recording. language null or "auto" = auto-detect."""
    whisper_model: str | None = None
    language: str | None = None
    diarize: bool = True


class TranscribeAgainManyRequest(TranscribeAgainRequest):
    """POST /transcripts/transcribe-again: several recordings, the same settings."""
    ids: list[int] = Field(min_length=1, max_length=10000)


class JobUpdateRequest(BaseModel):
    """PATCH /queue/jobs/{id}: only the fields sent are changed; language
    null or "auto" = auto-detect."""
    title: str | None = Field(default=None, min_length=1, max_length=200)
    whisper_model: str | None = Field(default=None, min_length=1)
    language: str | None = None
    diarize: bool | None = None

    @field_validator('title', mode='before')
    @classmethod
    def strip_title(cls, v):
        return v.strip() if isinstance(v, str) else v


class QueueOrderRequest(BaseModel):
    job_ids: list[str]


class QueueSettingsRequest(BaseModel):
    start_mode: Literal["auto", "manual"]


class JobDeleted(BaseModel):
    deleted: bool


class JobIdsRequest(BaseModel):
    """Several jobs at once, such as those selected in the sidebar."""
    ids: list[str] = Field(min_length=1, max_length=10000)


class JobsDeleted(BaseModel):
    """How many of the jobs were deleted: those already gone are not counted."""
    deleted: int


class SpeakerAssignmentRequest(BaseModel):
    """The segments that change, all together, by their start, and exactly one of:
    an existing speaker_id, or speaker_name to create a new speaker. color_index
    sets the new speaker's palette color and speaker_handle its handle instead of
    the one made from the name (both only with speaker_name). speaker_email: an
    address the speaker gets too, such as an invitee's of the recording's event."""
    speaker_id: str | None = None
    speaker_name: str | None = Field(default=None, min_length=1, max_length=128)
    color_index: int | None = None
    speaker_handle: str | None = Field(default=None, max_length=64)
    speaker_email: str | None = Field(default=None, max_length=320)

    @field_validator('speaker_name', mode='before')
    @classmethod
    def strip_name(cls, v):
        return v.strip() if isinstance(v, str) else v

    segment_starts: list[float] = Field(min_length=1)


class SpeakerAssignmentResponse(ResponseModel):
    """email_added: speaker_email was given to the speaker now (not theirs before).
    edited_segment_starts: those of the segments whose speaker the user had set
    already, for an undo to give back."""
    speaker_id: str
    email_added: bool = False
    edited_segment_starts: list[float] = []


class SpeakerAssignmentUndoRequest(BaseModel):
    """speaker_id is who the segments had: a voice removed by the assignment is not
    in memory any more, or UNASSIGNED. created_speaker_id is the speaker the
    assignment made, if it did. added_email is the address the assignment gave,
    taken back from whoever got the segments. edited_segment_starts: those the
    assignment answered as set by the user already; they stay marked as such."""
    segment_starts: list[float] = Field(min_length=1)
    speaker_id: str
    created_speaker_id: str | None = None
    added_email: str | None = Field(default=None, max_length=320)
    edited_segment_starts: list[float] = []


class SegmentTextRequest(BaseModel):
    text: str


class HighlightPoint(BaseModel):
    """A word of a segment: the segment by its start, the word by its place
    in the segment's text (from 0; a word is a run of characters other than
    white space)."""
    segment_start: float
    word: int = Field(ge=0)


class HighlightRangeRequest(BaseModel):
    """The words from one point to another, ends included, in either order."""
    model_config = ConfigDict(populate_by_name=True)
    from_: HighlightPoint = Field(alias="from")
    to: HighlightPoint


class HighlightPiece(ResponseModel):
    """The words of a highlight in one segment."""
    segment_start: float
    first_word: int
    last_word: int


class HighlightResponse(ResponseModel):
    """A highlight: a run of words in reading order, in pieces by segment, and
    its comment (plain text, null without one)."""
    id: int
    comment: str | None
    pieces: list[HighlightPiece]


class HighlightAdded(ResponseModel):
    """The highlights of the transcript after one was added, and the id of the
    highlight that covers the words."""
    id: int
    highlights: list[HighlightResponse]


class HighlightCommentRequest(BaseModel):
    """Plain text, several lines allowed; null or blank clears it."""
    comment: str | None


class TranscriptionModelInfo(BaseModel):
    """GET /models: a Whisper or diarization model of the catalog. bundled: part
    of the app (the diarization model), never downloaded or deleted."""
    id: str
    installed: bool
    bundled: bool
    name: str
    size: str
    speed: str
    kind: Literal["whisper", "diarization"]


class AlignmentModelInfo(BaseModel):
    """GET /models: the alignment model of a language; the UI names the language."""
    id: str
    installed: bool
    size: str
    kind: Literal["alignment"]


ModelInfo = Annotated[TranscriptionModelInfo | AlignmentModelInfo, Field(discriminator="kind")]


class ModelsFolder(BaseModel):
    """GET /models/folder: where this backend keeps every downloaded model."""
    path: str
    exists: bool


class DataResetResponse(BaseModel):
    transcripts: int
    speakers: int
    files: int


class GpuDevice(BaseModel):
    name: str
    driver: str
    compute_capability: str


class GpuStatus(BaseModel):
    blocked_reason: Literal[
        "unsupported_platform", "not_packaged", "no_nvidia", "driver_too_old", "gpu_too_old",
    ] | None
    gpu: GpuDevice | None
    min_driver: str | None
    min_compute_capability: str | None
    state: Literal["not_installed", "downloading", "pending_restart", "active", "error", "stale"]
    pending: Literal["install", "remove"] | None
    error: str | None
    download_size: int | None
    # The device of the next transcription job: "cuda" only if PyTorch can
    # use the GPU (cuda_available) and the user has not turned it off (use_gpu).
    device: str
    torch: str | None
    cuda_available: bool
    use_gpu: bool


class GpuDeviceChoice(BaseModel):
    """Whether transcription jobs use the GPU; from the next job on."""
    use_gpu: bool


class SearchHit(ResponseModel):
    """One match: in the title, a segment or a block (paragraph, list item) of
    the note. start, end and the speaker are those of a segment, else null; a
    segment of no speaker is unassigned. highlights are [start, end) ranges of
    the matches in snippet. block is the place of a note's block among its
    non-empty text blocks, from 0, else null."""
    kind: Literal["title", "segment", "note"]
    snippet: str
    highlights: list[list[int]]
    start: float | None
    end: float | None
    speaker_id: str | None
    speaker_name: str | None
    speaker_handle: str | None
    unassigned: bool
    block: int | None


class SearchRecording(ResponseModel):
    recording_id: int
    title: str
    created_at: str
    duration_sec: float
    hit_count: int              # every hit of the recording, not only the ones in hits
    hits: list[SearchHit]


class SearchSpeaker(ResponseModel):
    id: str
    name: str
    handle: str | None


class SearchResponse(ResponseModel):
    total_hits: int
    total_recordings: int
    recordings: list[SearchRecording]
    speakers: list[SearchSpeaker]   # named speakers whose name or handle starts with a word of the query


TranscriptResponse.model_rebuild()
