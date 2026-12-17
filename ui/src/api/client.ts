import type {
  TextFragment,
  AudioSource, Calendar, CalendarEvent, DataResetSummary, GpuStatus, JobWaveform, HandleFormat, Highlight, HighlightAdded, HighlightPoint, LiveRecording, MicWatch, ModelInfo, ModelsFolder, Note, NoteDocument, NoteSaved, RecordingEvent, RecordingEventKey, AppEvent, QueueJob, QueueJobUpdate, QueueSnapshot, QueueStartMode, QueueUpdate, RecordingLevels, RecordingSourceChange, RecordingSourceKind, RecordingStart, RefusalCode, Speaker, SpeakerCandidates, SpeakerDeleteSummary, SpeakerMergeSummary, SpeakerSample, SpeakerTranscript, SpeakerCreate, SpeakerUpdate, SearchResponse, Transcript, TranscriptListItem,
} from './types'
import type { GpuDownloadEvent, GpuRestartAnswer } from './gpu-events'
import type { ModelDownloadEvent } from './model-download-events'

// status 0: the request never got an answer. A refusal of the queue's job routes
// also says what it is about (code); the message is then for the user.
export class ApiError extends Error {
  readonly status: number
  readonly code: RefusalCode | null

  constructor(status: number, message: string, code: RefusalCode | null = null) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

// An existing speaker, or a new one by name. A new speaker without a handle gets the
// one the backend makes from the name. email: an address the speaker gets too, such as
// an invitee's of the recording's event.
export type SpeakerTarget = { id: string; email?: string } | { name: string; colorIndex?: number; handle?: string; email?: string }

// The segments that get a speaker, all or none.
export type SpeakerAssignment = { transcriptId: number; segmentStarts: readonly number[]; target: SpeakerTarget }

// Puts segments back under the speaker they had before an assignment. A reassign
// the other way would also take the segments the new speaker had before it.
// createdSpeakerId: the assignment made this speaker, and with nothing left they go.
// addedEmail: the address the assignment gave, taken back.
// editedSegmentStarts: those whose speaker the user had set before, as the assignment
// answered; they stay marked as set by hand.
export type SpeakerUndo = {
  transcriptId: number; segmentStarts: readonly number[]; speakerId: string; createdSpeakerId?: string; addedEmail?: string
  editedSegmentStarts?: readonly number[]
}

// A file for the transcription queue. A null model or language is the backend's own:
// its default model, and the language detected from the audio. No title is the file name.
export type NewQueueJob = { audioPath: string; whisperModel: string | null; language: string | null; title?: string | null; diarize?: boolean }

// A finished recording to transcribe again, as a new one would be.
export type TranscribeAgain = { whisperModel: string | null; language: string | null; diarize?: boolean }

// A search: the query, at least two characters, or none with a speaker or a date to
// list the recordings they keep; a speaker by handle; local days YYYY-MM-DD, both
// included; the order, most relevant first by default; a page of recordings.
export type SearchSort = 'relevance' | 'newest'
export type SearchParams = { q: string; speaker?: string; from?: string; to?: string; sort?: SearchSort; limit?: number; offset?: number }

// Bars evenly over a stretch of a recording, in seconds.
export type WaveformStretch = { bars: number; start: number; end: number }

// Everything a screen knows about the backend. Screens get it through
// useApi(), so they work the same on fixtures and on the real thing.
export interface ApiClient {
  // Today for the screens: the list's sections on fixtures must stay as on the boards.
  now(): Date
  listTranscripts(): Promise<TranscriptListItem[]>
  getTranscript(transcriptId: number): Promise<Transcript>
  // What an audio element plays for this recording, null when there is nothing to play.
  getAudioUrl(transcript: Transcript): string | null
  // One height from 0 to 1 per bar, on the scale of the whole recording.
  getWaveform(transcriptId: number, stretch: WaveformStretch): Promise<number[]>
  // The waveform of a job's audio over its whole length, and that length in seconds.
  getJobWaveform(jobId: string, bars: number): Promise<JobWaveform>
  // What the light pass of the live recording a job came from made while it was recorded.
  getJobLiveText(jobId: string): Promise<TextFragment[]>
  updateTranscriptTitle(transcriptId: number, title: string): Promise<void>
  // The recording is no longer new. Loading it does not do this.
  markTranscriptOpened(transcriptId: number): Promise<void>
  // Mark as read or unread, for one or several: unread ones are listed as not opened
  // until markTranscriptOpened. Ids that are not there are skipped.
  setTranscriptsOpened(transcriptIds: number[], opened: boolean): Promise<void>
  // Pin or unpin one or several: newly pinned ones go on top of Pinned in the order
  // given, one pinned already keeps its place. Ids that are not there are skipped.
  setTranscriptsPinned(transcriptIds: number[], pinned: boolean): Promise<void>
  // The order of Pinned, top first: every pinned recording once, or refused with
  // pin_order_stale.
  reorderPinned(transcriptIds: readonly number[]): Promise<void>
  // All or none; one that is not there counts as deleted.
  deleteTranscripts(transcriptIds: number[]): Promise<void>
  // The note of the recording; content is null when it has none.
  getNote(transcriptId: number): Promise<Note>
  // Replaces the note, as the editor, from version (null: there was none); a 409
  // note_version_conflict when the note has changed since. An empty note is deleted instead.
  saveNote(transcriptId: number, content: NoteDocument, version: number | null): Promise<NoteSaved>
  // Deletes the note, from version as saveNote; null: not checked.
  deleteNote(transcriptId: number, version: number | null): Promise<void>
  updateSegmentText(transcriptId: number, segmentStart: number, text: string): Promise<void>
  deleteSegment(transcriptId: number, segmentStart: number): Promise<void>
  // The highlights of the recording in reading order. Adding and removing take the
  // words from one point to another, ends included, in either order; adding merges
  // what they touch and answers with the id of the highlight that covers them.
  listHighlights(transcriptId: number): Promise<Highlight[]>
  addHighlight(transcriptId: number, from: HighlightPoint, to: HighlightPoint): Promise<HighlightAdded>
  removeHighlightWords(transcriptId: number, from: HighlightPoint, to: HighlightPoint): Promise<Highlight[]>
  // Plain text; null or blank clears it.
  setHighlightComment(transcriptId: number, highlightId: number, comment: string | null): Promise<void>
  deleteHighlight(transcriptId: number, highlightId: number): Promise<void>
  // emailAdded: the target's email was given to the speaker now.
  assignSpeaker(assignment: SpeakerAssignment): Promise<{ speakerId: string; emailAdded: boolean; editedSegmentStarts: number[] }>
  undoSpeakerAssignment(undo: SpeakerUndo): Promise<void>
  // Each speaker with no name, and each possible match: a speaker recognized with a
  // low similarity, to confirm.
  getSpeakerCandidates(transcriptId: number): Promise<SpeakerCandidates>
  // The possible match is the right speaker: they leave the review of the recording,
  // and nothing else changes. unconfirmPossibleMatch is its Undo.
  confirmPossibleMatch(transcriptId: number, speakerId: string): Promise<void>
  unconfirmPossibleMatch(transcriptId: number, speakerId: string): Promise<void>
  listSpeakers(): Promise<Speaker[]>
  // Recordings by the text of their segments, their title and their note. A query or a
  // filter the backend cannot run is refused with a 400 and a message for the user.
  search(params: SearchParams): Promise<SearchResponse>
  // A handle in the update is set by hand; an empty one goes back to the one made from
  // the name. A refused handle (code handle_taken, handle_invalid, handle_needs_name)
  // changes nothing.
  // A named speaker no recording has yet; refused like PATCH for a bad or taken handle.
  createSpeaker(create: SpeakerCreate): Promise<Speaker>
  updateSpeaker(speakerId: string, update: SpeakerUpdate): Promise<Speaker>
  // The handle a speaker named name gets now, numbered when taken. exclude: the speaker
  // being edited, whose own handle is free to them.
  getHandleSuggestion(name: string, exclude?: string): Promise<string>
  // How handles of speakers named from now on are made.
  getHandleFormat(): Promise<HandleFormat>
  setHandleFormat(format: HandleFormat): Promise<HandleFormat>
  // Whether the MCP server at /mcp answers agents; the backend keeps it, off by default.
  // A data reset turns it off.
  getMcpEnabled(): Promise<boolean>
  setMcpEnabled(enabled: boolean): Promise<boolean>
  // The calendars the user added, in that order. Adding, refreshing and removing go
  // through Electron (window.electronAPI), which holds their addresses; a data reset
  // clears their events and keeps them.
  listCalendars(): Promise<Calendar[]>
  // 422 for a blank name.
  renameCalendar(id: string, name: string): Promise<Calendar>
  // The cached events of every calendar that overlap [from, to), in order of start;
  // ISO 8601 times with their offset.
  listCalendarEvents(from: string, to: string): Promise<CalendarEvent[]>
  // Link to event and Change event: the recording keeps a snapshot of the cached event.
  // 409 when the cache no longer has it.
  linkEvent(transcriptId: number, event: RecordingEventKey): Promise<RecordingEvent>
  unlinkEvent(transcriptId: number): Promise<void>
  getSpeakerSample(speakerId: string, transcriptId?: number): Promise<SpeakerSample>
  // The recordings the speaker talks in, newest first.
  listSpeakerTranscripts(speakerId: string): Promise<SpeakerTranscript[]>
  // Every segment of the speaker becomes Unassigned, and their name, colour and voice
  // go. Refused with a 409 while a transcription or a recording runs.
  deleteSpeaker(speakerId: string): Promise<SpeakerDeleteSummary>
  // Every segment and possible match of the speaker goes to intoId, who keeps their
  // name, handle, colour and photo, or takes the merged speaker's when they have no
  // name; the merged speaker is gone. Refused with a 400 (merge_into_self) for the
  // speaker themselves and a 409 while a transcription or a recording runs.
  mergeSpeaker(speakerId: string, intoId: string): Promise<SpeakerMergeSummary>
  // A named speaker's photo: a square picture the UI has cropped, replacing the one
  // they had. Refused for a speaker without a name (code photo_needs_name).
  setSpeakerPhoto(speakerId: string, photo: Blob): Promise<Speaker>
  removeSpeakerPhoto(speakerId: string): Promise<Speaker>
  // What an audio element plays for a recording known by its id alone, such as the
  // one a voice sample comes from; null when there is nothing to play.
  getRecordingAudioUrl(transcriptId: number): string | null
  // Every model of the catalog with whether it is downloaded.
  listModels(): Promise<ModelInfo[]>
  // Where the backend keeps every model; it does not exist before the first download.
  getModelsFolder(): Promise<ModelsFolder>
  // Starts downloading a model, or joins its download already running, and answers the job.
  startModelDownload(modelId: string): Promise<string>
  cancelModelDownload(modelId: string, jobId: string): Promise<void>
  // Refused with a 409 while the running transcription needs the model.
  deleteModel(modelId: string): Promise<void>
  // The progress of a download until it ends. Returns what stops listening.
  watchModelDownload(jobId: string, listener: (event: ModelDownloadEvent) => void): () => void
  // GPU acceleration of the packaged app: what is there, the one CUDA download, its
  // removal, and whether the backend may restart now to apply either.
  getGpuStatus(): Promise<GpuStatus>
  // Refused with a 409 while the GPU does not qualify or a download runs.
  startGpuDownload(): Promise<string>
  cancelGpuDownload(jobId: string): Promise<void>
  watchGpuDownload(jobId: string, listener: (event: GpuDownloadEvent) => void): () => void
  removeGpuPack(): Promise<void>
  // A 409 when there is nothing to apply.
  requestGpuRestart(): Promise<GpuRestartAnswer>
  // Whether transcription jobs use the GPU, from the next job on; answers GET /gpu.
  setUseGpu(useGpu: boolean): Promise<GpuStatus>
  // Deletes every transcript, speaker and recording made in the app. Refused with a
  // 409 while a transcription or a recording runs.
  resetData(): Promise<DataResetSummary>
  getQueue(): Promise<QueueSnapshot>
  // Start and pause answer the queue after the change. A pause stops the running job at
  // once; it waits again at its place.
  startQueue(): Promise<QueueSnapshot>
  pauseQueue(): Promise<QueueSnapshot>
  // Every job of the queue exactly once, in the new order; anything else is a 400.
  reorderQueue(jobIds: readonly string[]): Promise<QueueSnapshot>
  // Takes the job and its copy of the audio away; a running job is stopped first. 404
  // when there is no such job.
  deleteQueueJob(jobId: string): Promise<void>
  // Several in one request, as deleteQueueJob each; those already gone are passed over.
  // How many were deleted.
  deleteQueueJobs(jobIds: readonly string[]): Promise<number>
  // The backend copies the file and answers the waiting job, or 400 when a model the
  // job needs is not installed or the file cannot be read.
  addQueueJob(job: NewQueueJob): Promise<QueueJob>
  // A job over the finished recording, which replaces its text and speakers when done
  // (its title and note stay). 409 transcript_busy when it has a job already, 400 when
  // a model the job needs is not installed.
  transcribeAgain(transcriptId: number, job: TranscribeAgain): Promise<QueueJob>
  // A job that gives a recording transcribed without speakers its speakers, keeping its
  // text. 400 without the diarization model or the alignment model of its language.
  identifySpeakers(transcriptId: number): Promise<QueueJob>
  // Both for several recordings, as selected in the sidebar: all queued in the order
  // given, or none, with a refusal that names the recording it is about.
  transcribeAgainMany(transcriptIds: number[], job: TranscribeAgain): Promise<QueueJob[]>
  identifySpeakersMany(transcriptIds: number[]): Promise<QueueJob[]>
  // Title, model or language of a job that is not running. Refused with a 400 when the
  // model or the alignment model of the language is not installed, 409 while it runs.
  updateQueueJob(jobId: string, update: QueueJobUpdate): Promise<QueueJob>
  // A failed job waits again, at the end of the queue. Refused with a 400 when a model it
  // needs is still not installed, 409 when the job has not failed.
  retryQueueJob(jobId: string): Promise<QueueJob>
  // Whether new jobs start on their own or wait for Start; the backend keeps it.
  setQueueStartMode(startMode: QueueStartMode): Promise<QueueSnapshot>
  // Live recording. The backend records the microphone and system audio, pauses the
  // queue and queues the recording when it stops; the window only starts it, shows it
  // (QueueSnapshot.recording) and stops it, so a recording outlives its window.
  // The system audio sources, the default output first; none where nothing can be captured.
  listCaptureSources(): Promise<AudioSource[]>
  // The microphones by name; the default one is not listed (mic_device null).
  listMicInputs(): Promise<AudioSource[]>
  // Whether the backend can tell that another app holds a microphone (a call started).
  getMicWatch(): Promise<MicWatch>
  // Answers the live recording. Refused with a 400 and the reason when a source cannot
  // run (a missing tool, no permission) or a model the job needs is not installed (with
  // its code), with a 409 while a recording runs.
  startRecording(request: RecordingStart): Promise<LiveRecording>
  // Answers at once, stopping; the recording is saved and queued after, and how it ended
  // comes with the queue's events. 409 without a live recording.
  stopRecording(): Promise<LiveRecording>
  // Mutes, unmutes or switches the device of a source while recording; answers the
  // live recording. Refused with a 400 and the reason when the source cannot start
  // (it stays off and the recording goes on), with a 409 when nothing is live.
  setRecordingSource(kind: RecordingSourceKind, change: RecordingSourceChange): Promise<LiveRecording>
  // About ten times a second while a recording is live. Returns the unsubscribe.
  subscribeRecordingLevels(listener: (levels: RecordingLevels) => void): () => void
  // The listener first gets the current snapshot. onConnection is told when the
  // connection is lost and when it is back. Returns the unsubscribe.
  subscribeQueueEvents(listener: (event: QueueUpdate) => void, onConnection?: (connected: boolean) => void): () => void
  // WS /ws/events: connected first, and again after each reconnection, then what
  // changed in the app's data. Returns the unsubscribe.
  subscribeAppEvents(listener: (event: AppEvent) => void): () => void
}
