import type { components } from './schema.gen'

type Schemas = components['schemas']

export type Segment = Schemas['SegmentResponse']
export type Transcript = Schemas['TranscriptResponse']
export type TranscriptListItem = Schemas['TranscriptListItem']
// The note of a recording: the editor's document (Tiptap JSON), null without one.
export type Note = Schemas['NoteResponse']
export type NoteDocument = NonNullable<Note['content']>
export type NoteSaved = Schemas['NoteSaved']
export type NoteWriter = Schemas['NoteWriterResponse']
// A run of words the user marked, in pieces by segment, and its comment (null without one).
export type Highlight = Schemas['HighlightResponse']
export type HighlightPoint = Schemas['HighlightPoint']
export type HighlightAdded = Schemas['HighlightAdded']
// WS /ws/events.
export type NoteChangedEvent = Schemas['NoteChangedEvent']
export type CalendarsChangedEvent = Schemas['CalendarsChangedEvent']
export type AppEvent = Schemas['EventsConnectedEvent'] | NoteChangedEvent | CalendarsChangedEvent
// A calendar the user added; its address stays in Electron. name '' until the feed
// gives one or the user names it.
export type Calendar = Schemas['CalendarResponse']
export type CalendarEvent = Schemas['CalendarEventResponse']
// The calendar event a recording is linked to: a snapshot taken when it was linked.
export type RecordingEvent = Schemas['RecordingEvent']
// A cached event, as PUT /transcripts/{id}/event names it.
export type RecordingEventKey = Schemas['RecordingEventRequest']
// photo_url: what an img shows as the speaker's photo, added by the client from
// photo; null without one.
export type Speaker = Schemas['SpeakerResponse'] & { photo_url?: string | null }
export type SpeakerSample = Schemas['SpeakerSampleResponse']
export type SpeakerUpdate = Schemas['SpeakerUpdateRequest']
export type SpeakerCreate = Schemas['SpeakerCreateRequest']
// How a handle is made from a name: ivan.petrov, i.petrov or ivan.p.
export type HandleFormat = Schemas['HandleFormatBody']['format']
export const DEFAULT_HANDLE_FORMAT: HandleFormat = 'first.last'
// A recording a speaker talks in, with whether its audio file is still there.
export type SpeakerTranscript = Schemas['SpeakerTranscriptItem']
// How many segments, in how many recordings, a deleted speaker left Unassigned.
export type SpeakerDeleteSummary = Schemas['SpeakerDeleteResponse']
export type SpeakerMergeSummary = Omit<Schemas['SpeakerMergeResponse'], 'speaker'> & { speaker: Speaker }
// What a refusal of the queue's job routes is about; the message is for the user.
export type RefusalCode = Schemas['RefusalResponse']['code']
export type QueueJob = Schemas['QueueJob']
export type QueueSnapshot = Schemas['QueueSnapshot']
// Only the fields given change. A null language is one detected from the audio.
export type QueueJobUpdate = Schemas['JobUpdateRequest']
export type QueueStartMode = Schemas['QueueSettingsRequest']['start_mode']
export type GpuStatus = Schemas['GpuStatus']
export type DataResetSummary = Schemas['DataResetResponse']
// A system audio source the backend can capture, by the name of its output device, or
// a microphone by its own name.
export type AudioSource = Schemas['AudioSource']
// The live recording in the queue snapshot; started_at is Unix time in seconds.
export type LiveRecording = Schemas['LiveRecording']
// A source of the live recording: on now or not, its device (null: the default), and
// whether this computer can record it at all.
export type RecordingSource = Schemas['RecordingSource']
export type RecordingSourceKind = 'mic' | 'system'
// Mute or unmute a source, or give it another device; a field left out stays.
export type RecordingSourceChange = Schemas['SourceChange']
// WS /ws/recording/levels: how loud each source is now, in dBFS; null for a source
// that is off or wrote nothing since the last message.
export type RecordingLevels = { mic: number | null; system: number | null }
// What a recording takes and what it is queued with when it stops. A null device or
// source is the default one.
// diarize: on unless said, as in the backend.
export type RecordingStart = Omit<Schemas['RecordingStartRequest'], 'diarize'> & { diarize?: boolean }
export type RecordingFailedEvent = Schemas['RecordingFailedEvent']
export type RecordingSourceLostEvent = Schemas['RecordingSourceLostEvent']
// Saved, but the system audio held zeros only: on macOS also what a refused permission gives.
export type RecordingSystemSilentEvent = Schemas['RecordingSystemSilentEvent']
// A call may have started (another app holds a microphone) or ended; the Electron main
// process turns them into notifications, the window does nothing with them.
export type MicAppActiveEvent = Schemas['MicAppActiveEvent']
export type CallEndedEvent = Schemas['CallEndedEvent']
// Whether this system tells when another app holds a microphone, and names it.
export type MicWatch = Schemas['MicWatchResponse']
export type JobDoneEvent = Schemas['JobDoneEvent']
export type JobFailedEvent = Schemas['JobFailedEvent']
export type HeartbeatEvent = Schemas['HeartbeatEvent']
// The running job's text as Whisper makes it, or the live recording's as its light pass
// makes it: from index `at`, or its whole text with reset.
export type TextFragmentsEvent = Schemas['TextFragmentsEvent']
// A piece of that text; the light pass marks a stretch it skipped to keep up (`skipped`).
export type TextFragment = Schemas['TextFragment'] | Schemas['SkippedText']
// The light pass of the live recording: its state, null when it was started without one.
export type LiveTranscriptionState = Schemas['LiveTranscriptionState']
export type JobProgressState = Schemas['JobProgressState']
export type JobWaveform = Schemas['JobWaveformResponse']
// A row of GET /models. Alignment models carry only their id and whether they are there.
export type ModelInfo = Schemas['TranscriptionModelInfo'] | Schemas['AlignmentModelInfo']
export type ModelsFolder = Schemas['ModelsFolder']

// What WS /ws/queue sends. Heartbeats only keep the connection alive, so
// subscribers get the rest.
export type QueueEvent = QueueUpdate | HeartbeatEvent
export type QueueUpdate = QueueSnapshot | JobDoneEvent | JobFailedEvent | RecordingFailedEvent | RecordingSourceLostEvent
  | RecordingSystemSilentEvent | MicAppActiveEvent | CallEndedEvent | TextFragmentsEvent

// A known speaker that an unrecognized one may be. score is cosine similarity,
// suggested marks the first candidate when it is close enough.
export type SpeakerCandidate = Schemas['SpeakerCandidate']

// By unrecognized speaker id: the closest candidates first and a clip of the voice.
export type SpeakerCandidates = Record<string, Schemas['UnknownSpeakerCandidates']>

// GET /search: recordings found by their text, title and note, most relevant or newest first.
export type SearchResponse = Schemas['SearchResponse']
export type SearchRecording = Schemas['SearchRecording']
export type SearchHit = Schemas['SearchHit']
export type SearchSpeaker = Schemas['SearchSpeaker']

export const UNASSIGNED = 'UNASSIGNED'

// A user's correction replaces the match in speaker_resolved, so it wins over automatic results.
export function effectiveSpeaker(segment: Segment): string {
  if (segment.unassigned) return UNASSIGNED
  return segment.speaker_resolved ?? segment.speaker_raw
}

// The longest title the backend takes, for a recording (TranscriptUpdateRequest) and a
// queued job (JobUpdateRequest) alike.
export const TITLE_MAX_LENGTH = 200
