import type { GpuDownloadEvent } from '../gpu-events'
import { fixtureSearch } from './search'
import { ApiError, type ApiClient, type SpeakerAssignment, type SpeakerUndo } from '../client'
import { effectiveSpeaker, UNASSIGNED, type AudioSource, type Calendar, type CalendarEvent, type RecordingEvent, type GpuStatus, type LiveRecording, type MicWatch, type RecordingLevels, type RecordingSourceChange, type RecordingSourceKind, type RecordingStart, type TextFragment, type HandleFormat, type ModelInfo, type QueueJob, type QueueSnapshot, type QueueUpdate, type Segment, type NoteDocument, type NoteWriter, type AppEvent, type Speaker, type SpeakerCandidates, type Transcript, type Highlight, type HighlightPoint } from '../types'
import { BOARDS, type FixtureBoard, type FixtureData } from './boards'
import { FIXTURE_GPU, FIXTURE_NOW, GONE_AUDIO_IDS, PLANNING_CALL, queueSnapshot, WEEKLY_SYNC_ID } from './data'
import { weeklySyncNote } from './notes'
import type { JSONContent } from '@tiptap/react'
import { rewriteMentions, type MentionChange } from '../../components/NoteEditor/note-content'
import { fixtureModels } from './models'
import { addSpan, piecesOf, removeSpan, spanOf, wordIndex, wordSpans, type Span } from '../highlight-words'
import type { EventScript } from './event-scripts'
import type { ModelDownloadEvent } from '../model-download-events'
import type { DownloadFailure } from '../../transcribe/download-errors'
import { createTestAudioUrl } from './test-audio'
import { fixtureLevels } from './waveform'
import { baseHandle, uniqueHandle } from './handles'

export type FixtureScenario = 'default' | 'loading' | 'empty' | 'error'

export type FixtureOptions = {
  scenario?: FixtureScenario
  board?: FixtureBoard
  // Recordings with nothing to play.
  noAudio?: boolean
  // No models downloaded: a file for the queue gets the backend's 400.
  noModels?: boolean
  // The ids of the downloaded models, in place of DEFAULT_INSTALLED.
  installedModels?: readonly string[]
  // A broken installation: the diarization model the app ships is missing.
  brokenInstall?: boolean
  // A model download goes up a quarter every step and then installs the model, or
  // fails at the end with downloadFails: with that code, a timeout (network) for true.
  // The GPU download fails with it too.
  downloadStepMs?: number
  downloadFails?: boolean | DownloadFailure
  // What GET /gpu says; a packaged Linux app with an RTX 4060 and nothing installed by
  // default. The CUDA download goes as model downloads do, then waits for a restart,
  // which the fixtures apply as soon as the app may restart.
  gpu?: Partial<GpuStatus>
  // The system audio sources; FIXTURE_CAPTURE_SOURCES by default, none for a computer
  // where nothing can be captured.
  captureSources?: readonly AudioSource[]
  // The microphones; FIXTURE_MIC_INPUTS by default.
  micInputs?: readonly AudioSource[]
  // What GET /audio/mic-watch says; Linux with pactl by default.
  micWatch?: MicWatch
  // One method behaving differently, e.g. a failing save on a loaded screen.
  overrides?: Partial<ApiClient>
  // The highlights of recordings by id, none by default. Their ids are kept.
  highlights?: Record<number, Highlight[]>
  // The calendars the user added, none by default.
  calendars?: Calendar[]
  // The cached events of those calendars, none by default.
  calendarEvents?: CalendarEvent[]
  // The events recordings are linked to, by recording id; none by default.
  recordingEvents?: Record<number, RecordingEvent>
  // The pinned recordings by id, top first; none by default.
  pinned?: number[]
}

export type FixtureClient = ApiClient & {
  // Plays the script from now on. Returns what stops it.
  playEvents(script: EventScript): () => void
  // Loses the connection to the backend or brings it back.
  setConnected(connected: boolean): void
  // Writes a note as another writer would (an agent through MCP by default), with its
  // note_changed unless unheard, as while the socket is down. Returns the new version,
  // null for a deleted note.
  writeNoteElsewhere(transcriptId: number, content: NoteDocument | null, options?: { writer?: NoteWriter; unheard?: boolean }): number | null
  // The calendars as Electron or a background refresh leave them, with calendars_changed.
  setCalendars(calendars: Calendar[]): void
  // The cached events as a refresh leaves them, with calendars_changed.
  setCalendarEvents(events: CalendarEvent[]): void
}

const EDITOR_WRITER: NoteWriter = { kind: 'editor', name: null }
const AGENT_WRITER: NoteWriter = { kind: 'mcp', name: 'Claude Code' }

// What the backend answers for a job that looks for speakers in a broken installation.
export const NO_MODELS = 'The speaker diarization model is missing from this installation. Reinstall Sonorus.'

// The backend's 400 for a job whose models are not all downloaded, in its order: first a
// language no alignment model exists for.
function missingModelError(models: readonly ModelInfo[], whisperModel: string | null, language: string | null, diarize = true): ApiError | null {
  const installed = (id: string) => models.some(model => model.id === id && model.installed)
  if (language !== null && !models.some(model => model.kind === 'alignment' && model.id === language)) {
    return new ApiError(400, `Language "${language}" has no alignment model and cannot be transcribed. If it was detected wrongly, choose the recording's language in Transcription settings.`, 'language_not_supported')
  }
  if (whisperModel !== null && !installed(whisperModel)) {
    return new ApiError(400, `Whisper model "${whisperModel}" is not installed. Download it in Settings.`)
  }
  if (diarize && !installed('diarize')) return new ApiError(400, NO_MODELS, 'diarization_model_missing')
  const alignment = models.find(model => model.kind === 'alignment' && model.id === language)
  if (alignment && !alignment.installed) {
    return new ApiError(400, `Alignment model for language "${language}" is not installed. Download it in Settings.`)
  }
  return null
}

// What the backend says for each code: the exception as raised, and the code.
const DOWNLOAD_ERRORS: Record<DownloadFailure, string> = {
  network: 'LocalEntryNotFoundError: Connection to huggingface.co timed out',
  failed: 'OSError: [Errno 28] No space left on device',
}
const downloadError = (code: DownloadFailure) => ({ type: 'error' as const, message: DOWNLOAD_ERRORS[code], code })

// The sources of a Linux desktop with HDMI and Bluetooth headphones.
export const FIXTURE_CAPTURE_SOURCES: readonly AudioSource[] = [
  { id: '@DEFAULT_MONITOR@', label: 'System audio (default)' },
  { id: 'alsa_output.pci-0000_01_00.1.hdmi-stereo.monitor', label: 'AD107 High Definition Audio Controller Digital Stereo (HDMI) [SAMSUNG]' },
  { id: 'bluez_output.58_18_62_38_72_FA.1.monitor', label: 'WH-1000XM5' },
]

// The microphones of the same desktop; the default one is not listed.
export const FIXTURE_MIC_INPUTS: readonly AudioSource[] = [
  { id: 'alsa_input.usb-046d_C922_Pro_Stream_Webcam-02.iec958-stereo', label: 'C922 Pro Stream Webcam Digital Stereo (IEC958)' },
  { id: 'alsa_input.usb-Maono_PD300X-00.analog-stereo', label: 'Maono Dynamic Microphone Analog Stereo' },
]

// A source whose capture the backend refuses, as when parec is missing.
export const BROKEN_SOURCE = 'broken.monitor'
export const BROKEN_SOURCE_ERROR = 'System audio capture needs parec. Install pulseaudio-utils and try again.'
// A microphone the backend refuses, as one unplugged since it was listed.
export const BROKEN_MIC = 'alsa_input.unplugged'
export const BROKEN_MIC_ERROR = 'The selected microphone is not available: alsa_input.unplugged. Choose another microphone and try again.'
// A microphone the system does not let Sonorus record, as on macOS with access refused.
export const DENIED_MIC = 'denied.microphone'
export const DENIED_MIC_ERROR = 'Sonorus may not use the microphone. Allow it in System Settings → Privacy & Security → Microphone, then try again.'
const deniedMic = () => new ApiError(400, DENIED_MIC_ERROR, 'mic_permission_denied')

const RECORDINGS_DIR = '/home/me/.config/sonorus/recordings'
export const FIXTURE_MODELS_DIR = '/home/me/.config/sonorus/.models'

const EMPTY: FixtureData = { transcripts: [], details: [], speakers: [], candidates: {} }

const readAsDataUrl = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader()
  reader.onload = () => resolve(reader.result as string)
  reader.onerror = () => reject(reader.error)
  reader.readAsDataURL(blob)
})

// The same interface as the backend client, on data kept in memory. Each client
// has its own copy, so stories and tests do not see each other's changes.
export function createFixtureClient({
  scenario = 'default', board = 'review', noAudio = false, noModels = false, installedModels, brokenInstall = false,
  downloadStepMs = 400, downloadFails = false, gpu: gpuStatus = {}, captureSources = FIXTURE_CAPTURE_SOURCES, micInputs = FIXTURE_MIC_INPUTS, micWatch = { available: true, names: true }, overrides = {},
  highlights: givenHighlights = {}, calendars: givenCalendars = [], calendarEvents: givenEvents = [], recordingEvents = {},
  pinned = [],
}: FixtureOptions = {}): FixtureClient {
  let calendars = structuredClone(givenCalendars)
  let calendarEvents = structuredClone(givenEvents)
  const instant = (iso: string) => new Date(iso).getTime()
  // As the backend: the event a recording is linked to, its title in the list.
  const setEvent = (id: number, event: RecordingEvent | null) => {
    transcript(id).event = event
    const item = listItem(id)
    if (item) item.event_title = event?.title ?? null
  }
  const audioUrls = new Map<number, string>()
  const models = fixtureModels(noModels ? [] : installedModels, { brokenInstall })
  // The first download makes the models folder; deleting the models leaves it.
  let modelsFolderMade = false
  const data = structuredClone(scenario === 'empty' ? EMPTY : BOARDS[board])
  for (const item of data.transcripts) {
    const place = pinned.indexOf(item.id)
    item.pinned = place < 0 ? null : place
  }
  // As the backend: the place of each pinned one, the smallest on top.
  const pinnedNow = () => data.transcripts.filter(t => t.pinned != null).sort((a, b) => a.pinned! - b.pinned!).map(t => t.id)
  let queue: QueueSnapshot = queueSnapshot()
  // Notes by recording: the weekly sync has one, wherever it is.
  // Notes by recording: the weekly sync has one, wherever it is. Versions from one
  // counter for all notes, as the backend's.
  type StoredNote = { content: NoteDocument; updated_at: string; version: number; writer: NoteWriter }
  const notes = new Map<number, StoredNote>(
    data.details.some(t => t.id === WEEKLY_SYNC_ID)
      ? [[WEEKLY_SYNC_ID, { content: weeklySyncNote(), updated_at: FIXTURE_NOW.toISOString(), version: 1, writer: { kind: 'editor', name: null } }]]
      : [],
  )
  let lastNoteVersion = notes.size
  const appListeners = new Set<(event: AppEvent) => void>()
  const tellApp = (event: AppEvent) => appListeners.forEach(listener => listener(structuredClone(event)))
  // As PUT and DELETE of the backend: expected undefined is not checked, null is no note.
  const writeNote = (id: number, content: NoteDocument | null, expected: number | null | undefined, writer: NoteWriter, heard = true) => {
    transcript(id)
    const current = notes.get(id)?.version ?? null
    if (expected !== undefined && expected !== current) {
      throw new ApiError(409, 'The note changed since this version: read it again', 'note_version_conflict')
    }
    if (content === null) {
      if (notes.delete(id) && heard) tellApp({ type: 'note_changed', transcript_id: id, version: null, writer })
      return null
    }
    const saved = { version: ++lastNoteVersion, updated_at: FIXTURE_NOW.toISOString() }
    notes.set(id, { content: structuredClone(content), ...saved, writer })
    if (heard) tellApp({ type: 'note_changed', transcript_id: id, version: saved.version, writer })
    return saved
  }
  const listeners = new Set<(event: QueueUpdate) => void>()

  // Highlights as the backend keeps them: runs of words with their ids. An edit of a
  // paragraph here drops the highlight of all its words, a simpler rule than the
  // backend's word by word one.
  const highlights = new Map<number, Span[]>()
  let lastHighlightId = 0
  for (const [id, list] of Object.entries(givenHighlights)) {
    const found = data.details.find(t => t.id === Number(id))
    if (!found) continue
    const index = wordIndex(found.segments)
    highlights.set(found.id, list.flatMap(h => spanOf(h, index) ?? []))
    lastHighlightId = Math.max(lastHighlightId, ...list.map(h => h.id))
  }
  const highlightsOf = (id: number): Highlight[] => {
    const found = transcript(id)
    return (highlights.get(id) ?? []).map(span => ({ id: span.id!, comment: span.comment, pieces: piecesOf(span, found.segments) }))
  }
  const storeSpans = (id: number, spans: Span[]) => {
    const stored = spans.map(span => (span.id === null ? { ...span, id: ++lastHighlightId } : span))
    highlights.set(id, stored)
    return stored
  }
  const refuseIfBusy = (id: number) => {
    if (queue.jobs.some(job => job.transcript_id === id && job.status !== 'failed')) {
      throw new ApiError(409, 'This recording is in the transcription queue. Wait until it is done.', 'transcript_busy')
    }
  }
  const wordsOf = (id: number, from: HighlightPoint, to: HighlightPoint) => {
    const index = wordIndex(transcript(id).segments)
    const a = index.at(from)
    const b = index.at(to)
    if (a === null || b === null) throw new ApiError(404, 'No such word')
    return [Math.min(a, b), Math.max(a, b)] as const
  }
  // A segment's words change or go: theirs lose the highlight, the others move along.
  const dropWordsOf = (id: number, start: number, change: () => void) => {
    const found = transcript(id)
    const before = [...found.segments].sort((a, b) => a.start - b.start).map(segment => ({ start: segment.start, count: wordSpans(segment.text).length }))
    const spans = highlights.get(id) ?? []
    change()
    if (spans.length === 0) return
    const after = wordIndex(found.segments)
    const mapping = before.flatMap(({ start: segmentStart, count }) => {
      if (segmentStart === start) return Array<number | null>(count).fill(null)
      return Array.from({ length: count }, (_, word) => after.at({ segment_start: segmentStart, word }))
    })
    const next: Span[] = []
    for (const span of spans) {
      const kept = mapping.slice(span.first, span.last + 1).filter((m): m is number => m !== null)
      if (kept.length) next.push({ ...span, first: kept[0], last: kept.at(-1)! })
    }
    highlights.set(id, next)
  }

  // Every call goes through here, so the scenario covers all of them. Results
  // are copies: only the client's own methods change its data.
  const answer = <T>(read: () => T): Promise<T> => {
    if (scenario === 'loading') return new Promise(() => {})
    if (scenario === 'error') return Promise.reject(new ApiError(500, 'Server error 500'))
    try {
      return Promise.resolve(structuredClone(read()))
    } catch (err) {
      return Promise.reject(err)
    }
  }

  const transcript = (id: number) => {
    const found = data.details.find(t => t.id === id)
    if (!found) throw new ApiError(404, 'Transcript not found')
    return found
  }
  const listItem = (id: number) => data.transcripts.find(t => t.id === id)
  for (const [id, event] of Object.entries(recordingEvents)) setEvent(Number(id), structuredClone(event))
  const segmentAt = (id: number, start: number) => {
    const found = transcript(id).segments.find(s => s.start === start)
    if (!found) throw new ApiError(404, 'Segment not found')
    return found
  }
  const speaker = (id: string) => {
    const found = data.speakers.find(s => s.id === id)
    if (!found) throw new ApiError(404, 'Speaker not found')
    return found
  }

  // Speaker handles as the backend keeps them: unique whatever the case, refused with a
  // code, made from the name in the handle format unless set by hand.
  let handleFormat: HandleFormat = 'first.last'
  let mcpEnabled = false
  const takenHandles = (exclude?: string) => data.speakers.flatMap(s => (s.handle && s.id !== exclude ? [s.handle] : []))
  const autoHandle = (name: string, exclude?: string) => uniqueHandle(baseHandle(name, handleFormat), takenHandles(exclude))
  const checkHandle = (text: string, exclude?: string) => {
    const handle = text.trim().replace(/^@+/, '').trim().toLowerCase()
    if (!/^[a-z0-9][a-z0-9._-]{0,31}$/.test(handle)) {
      throw new ApiError(400, 'Use lowercase Latin letters, digits, dots, hyphens and underscores, up to 32, starting with a letter or a digit.', 'handle_invalid')
    }
    const owner = data.speakers.find(s => s.id !== exclude && s.handle?.toLowerCase() === handle)
    if (owner) throw new ApiError(409, `@${handle} is taken by ${owner.name ?? 'another speaker'}.`, 'handle_taken')
    return handle
  }

  // As the backend: an address trimmed and in lower case, one @ with something on both
  // sides, no spaces; one speaker's at most.
  const checkEmail = (text: string, owner: string | null, named: boolean) => {
    const email = text.trim().toLowerCase()
    const [local, domain, ...more] = email.split('@')
    if (!local || !domain || more.length || /\s/.test(email) || email.length > 254) {
      throw new ApiError(400, 'Enter an email address such as name@example.com.', 'email_invalid')
    }
    if (!named) throw new ApiError(400, 'Give the speaker a name first.', 'email_needs_name')
    const other = data.speakers.find(s => s.id !== owner && s.emails.includes(email))
    if (other) throw new ApiError(409, `${email} is used by ${other.name ?? 'another speaker'}.`, 'email_taken')
    return email
  }

  // A handle given is checked before anyone is made.
  const createNamed = (name: string, handle: string | null | undefined, colorIndex: number | null | undefined, transcripts: number): Speaker => {
    const own = handle?.trim() ? checkHandle(handle) : null
    const created: Speaker = {
      id: crypto.randomUUID(),
      name,
      handle: own ?? autoHandle(name),
      handle_manual: own != null,
      color_index: colorIndex ?? 0,
      photo: null,
      emails: [],
      segments: 0,
      transcripts,
      duration_sec: 0,
      last_seen: transcripts ? new Date().toISOString() : '',
    }
    data.speakers.push(created)
    return created
  }

  const resolveTarget = (target: SpeakerAssignment['target']): string => {
    if ('id' in target) return speaker(target.id).id
    return createNamed(target.name, target.handle, target.colorIndex, 1).id
  }

  // What the review of a speaker had when the speaker was left with no segments.
  const reviewed = new Map<number, SpeakerCandidates>()

  const assign = (assignment: SpeakerAssignment) => {
    const { transcriptId, segmentStarts, target } = assignment
    // All or none: a segment that is not there changes nothing and creates no one.
    const changed = segmentStarts.map(start => segmentAt(transcriptId, start))
    // Checked before anything is made or moved.
    const email = target.email ? checkEmail(target.email, 'id' in target ? target.id : null, 'id' in target ? !!speaker(target.id).name : true) : null
    const speakerId = resolveTarget(target)
    const owner = speaker(speakerId)
    const emailAdded = email !== null && !owner.emails.includes(email)
    if (emailAdded) owner.emails = [...owner.emails, email].sort()
    const from = new Set(changed.map(effectiveSpeaker))
    const editedSegmentStarts = changed.filter(segment => segment.speaker_edited).map(segment => segment.start)
    // The backend keeps one speaker per segment: a correction is in speaker_resolved.
    for (const segment of changed) {
      segment.speaker_resolved = speakerId
      segment.unassigned = false
      segment.speaker_edited = true
    }
    countEdits(transcriptId)
    const left = new Set(transcript(transcriptId).segments.map(effectiveSpeaker))
    const candidates = data.candidates[transcriptId] ?? {}
    // A speaker with no segments left has nothing to review.
    for (const id of from) {
      if (left.has(id) || !candidates[id]) continue
      reviewed.set(transcriptId, { ...reviewed.get(transcriptId), [id]: candidates[id] })
      delete candidates[id]
    }
    const item = listItem(transcriptId)
    if (item) item.speakers = [...left]
    return { speakerId, emailAdded, editedSegmentStarts }
  }

  // The job's text of segments the user edited, by `${transcript id}:${start}`.
  const jobTexts = new Map<string, string>()
  // The list counts a recording's edited segments, as the backend does.
  const countEdits = (transcriptId: number) => {
    const item = listItem(transcriptId)
    if (item) item.edited_segments = transcript(transcriptId).segments.filter(s => s.speaker_edited || s.text_edited).length
  }

  const undo = ({ transcriptId, segmentStarts, speakerId, createdSpeakerId, addedEmail, editedSegmentStarts = [] }: SpeakerUndo) => {
    const segments = transcript(transcriptId).segments.filter(segment => segmentStarts.includes(segment.start))
    // The address the assignment gave goes back, only from whoever got the segments.
    const holders = new Set(segments.map(effectiveSpeaker))
    const email = addedEmail?.trim().toLowerCase()
    for (const holder of data.speakers) {
      if (email && holder.id !== speakerId && holders.has(holder.id)) holder.emails = holder.emails.filter(e => e !== email)
    }
    for (const segment of segments) {
      segment.unassigned = speakerId === UNASSIGNED
      segment.speaker_resolved = speakerId === UNASSIGNED ? null : speakerId
      segment.speaker_edited = editedSegmentStarts.includes(segment.start)
    }
    countEdits(transcriptId)
    const before = reviewed.get(transcriptId)?.[speakerId]
    if (before) (data.candidates[transcriptId] ??= {})[speakerId] = before
    const item = listItem(transcriptId)
    if (item) item.speakers = [...new Set(transcript(transcriptId).segments.map(effectiveSpeaker))]
    if (createdSpeakerId && !data.details.some(t => t.segments.some(s => effectiveSpeaker(s) === createdSpeakerId))) {
      data.speakers = data.speakers.filter(s => s.id !== createdSpeakerId)
    }
  }

  // A confirmed possible match waits here for its Undo, as the backend keeps its score.
  const confirmed = new Map<number, SpeakerCandidates>()
  const confirm = (transcriptId: number, speakerId: string) => {
    transcript(transcriptId)
    const answer = data.candidates[transcriptId]?.[speakerId]
    if (confirmed.get(transcriptId)?.[speakerId]) return
    if (!answer?.possible_match) throw new ApiError(404, 'No recognized speaker to confirm')
    confirmed.set(transcriptId, { ...confirmed.get(transcriptId), [speakerId]: answer })
    delete data.candidates[transcriptId][speakerId]
  }
  const unconfirm = (transcriptId: number, speakerId: string) => {
    transcript(transcriptId)
    const answer = confirmed.get(transcriptId)?.[speakerId]
    if (data.candidates[transcriptId]?.[speakerId]?.possible_match) return
    if (!answer) throw new ApiError(404, 'No recognized speaker to confirm')
    delete confirmed.get(transcriptId)![speakerId]
    ;(data.candidates[transcriptId] ??= {})[speakerId] = answer
  }

  // A recording of the list has segments only when it is one of the details; for the
  // others, one turn of each of its speakers, so their samples and stats are there too.
  const recordingSegments = (id: number): Segment[] => {
    const detail = data.details.find(t => t.id === id)
    if (detail) return detail.segments
    const item = listItem(id)
    if (!item) throw new ApiError(404, 'Transcript not found')
    return item.speakers.map((speakerId, i) => ({
      start: i * 6, end: i * 6 + 5, text: `Something said in "${item.title}".`,
      speaker_raw: `SPEAKER_0${i}`, speaker_resolved: speakerId, unassigned: false, speaker_edited: false, text_edited: false,
    }))
  }
  const hasAudio = (id: number) => !noAudio && !GONE_AUDIO_IDS.includes(id)

  const speakerTranscripts = (speakerId: string) => {
    speaker(speakerId)
    return data.transcripts.flatMap(item => {
      const own = recordingSegments(item.id).filter(s => effectiveSpeaker(s) === speakerId)
      if (own.length === 0) return []
      return [{
        id: item.id, title: item.title, created_at: item.created_at, segments: own.length,
        duration_sec: own.reduce((sum, s) => sum + s.end - s.start, 0), has_audio: hasAudio(item.id),
      }]
    })
  }

  // As TranscriptStorageService.rewrite_note_mentions().
  const rewriteNotes = (change: MentionChange) => {
    for (const [id, note] of notes) {
      const content = rewriteMentions(note.content as JSONContent, change) as NoteDocument
      if (content !== note.content) notes.set(id, { ...note, content })
    }
  }

  const deleteSpeaker = (speakerId: string) => {
    speaker(speakerId)
    if (queue.running_job_id) throw new ApiError(409, 'A transcription is in progress')
    if (queue.recording) throw new ApiError(409, 'A recording is in progress')
    let segments = 0
    const touched = new Set<number>()
    for (const t of data.details) {
      for (const s of t.segments) {
        if (effectiveSpeaker(s) !== speakerId) continue
        s.speaker_resolved = null
        s.unassigned = true
        segments++
        touched.add(t.id)
      }
      delete data.candidates[t.id]?.[speakerId]
    }
    for (const item of data.transcripts) {
      if (!item.speakers.includes(speakerId)) continue
      if (!data.details.some(t => t.id === item.id)) {
        segments++
        touched.add(item.id)
      }
      item.speakers = item.speakers.filter(id => id !== speakerId)
    }
    rewriteNotes({ kind: 'delete', id: speakerId, name: data.speakers.find(s => s.id === speakerId)?.name })
    data.speakers = data.speakers.filter(s => s.id !== speakerId)
    return { segments, transcripts: touched.size }
  }

  // As CommitService.merge_speaker(): the segments and possible matches of one
  // speaker go to the other, who takes their name, handle, colour and photo only
  // when they have no name.
  const mergeSpeaker = (speakerId: string, intoId: string) => {
    const from = speaker(speakerId)
    const into = speaker(intoId)
    if (queue.running_job_id) throw new ApiError(409, 'A transcription is in progress')
    if (queue.recording) throw new ApiError(409, 'A recording is in progress')
    if (speakerId === intoId) throw new ApiError(400, 'Choose another speaker to merge into.', 'merge_into_self')
    let segments = 0
    const touched = new Set<number>()
    for (const t of data.details) {
      for (const s of t.segments) {
        if (effectiveSpeaker(s) !== speakerId) continue
        s.speaker_resolved = intoId
        segments++
        touched.add(t.id)
      }
      const candidates = data.candidates[t.id]
      if (candidates?.[speakerId]) {
        if (!candidates[intoId]) candidates[intoId] = candidates[speakerId]
        delete candidates[speakerId]
      }
    }
    let newRecordings = 0
    for (const item of data.transcripts) {
      if (!item.speakers.includes(speakerId)) continue
      if (!data.details.some(t => t.id === item.id)) {
        segments++
        touched.add(item.id)
      }
      if (!item.speakers.includes(intoId)) newRecordings++
      item.speakers = item.speakers.flatMap(id => (id === speakerId ? (item.speakers.includes(intoId) ? [] : [intoId]) : [id]))
    }
    rewriteNotes({ kind: 'merge', from: speakerId, into: intoId })
    data.speakers = data.speakers.filter(s => s.id !== speakerId)
    if (!into.name && from.name) {
      Object.assign(into, { name: from.name, handle: from.handle, handle_manual: from.handle_manual, color_index: from.color_index, photo: from.photo, photo_url: from.photo_url })
    }
    const lastSeen = [into.last_seen, from.last_seen].filter(Boolean).sort().at(-1) ?? null
    Object.assign(into, {
      segments: into.segments + segments, transcripts: into.transcripts + newRecordings,
      duration_sec: into.duration_sec + from.duration_sec, last_seen: lastSeen,
    })
    return { speaker: into, segments, transcripts: touched.size }
  }

  const connectionListeners = new Set<(connected: boolean) => void>()

  // Downloads by job, one per model as on the backend; a job is gone once it ended.
  type Download = { modelId: string; pct: number; timer: ReturnType<typeof setInterval>; listeners: Set<(event: ModelDownloadEvent) => void> }
  const downloads = new Map<string, Download>()
  const endDownload = (jobId: string, event: ModelDownloadEvent) => {
    const download = downloads.get(jobId)
    if (!download) return
    clearInterval(download.timer)
    downloads.delete(jobId)
    download.listeners.forEach(listener => listener(event))
  }
  const startDownload = (modelId: string) => {
    const model = models.find(m => m.id === modelId)
    if (!model) throw new ApiError(422, `Unknown model '${modelId}'`)
    if (model.kind === 'diarization') throw new ApiError(400, `Model "${modelId}" is part of Sonorus: it is not downloaded or deleted.`)
    const running = [...downloads].find(([, download]) => download.modelId === modelId)
    if (running) return running[0]
    const jobId = crypto.randomUUID()
    const download: Download = {
      modelId, pct: 0, listeners: new Set(),
      timer: setInterval(() => {
        download.pct = Math.min(100, download.pct + 25)
        download.listeners.forEach(listener => listener({ type: 'progress', pct: download.pct }))
        if (download.pct < 100) return
        if (downloadFails) return endDownload(jobId, downloadError(downloadFails === true ? 'network' : downloadFails))
        model.installed = true
        endDownload(jobId, { type: 'done' })
      }, downloadStepMs),
    }
    downloads.set(jobId, download)
    return jobId
  }

  let gpu: GpuStatus = { ...FIXTURE_GPU, ...gpuStatus }
  type GpuJob = { id: string; pct: number; timer: ReturnType<typeof setInterval>; listeners: Set<(event: GpuDownloadEvent) => void> }
  let gpuJob: GpuJob | null = null
  // As the backend: the next job's device follows the choice only where CUDA is there.
  const setUseGpu = (useGpu: boolean) => gpu = { ...gpu, use_gpu: useGpu, device: useGpu && gpu.cuda_available ? 'cuda' : 'cpu' }
  const endGpuJob = (event: GpuDownloadEvent) => {
    const job = gpuJob
    if (!job) return
    clearInterval(job.timer)
    gpuJob = null
    gpu = { ...gpu, state: event.type === 'done' ? 'pending_restart' : gpu.state === 'downloading' ? 'not_installed' : gpu.state, pending: event.type === 'done' ? 'install' : gpu.pending }
    job.listeners.forEach(listener => listener(event))
  }
  const startGpuJob = () => {
    if (gpu.blocked_reason) throw new ApiError(409, gpu.blocked_reason)
    if (gpuJob) throw new ApiError(409, 'already_downloading')
    if (gpu.state === 'active' || gpu.state === 'pending_restart') throw new ApiError(409, 'installed')
    const job: GpuJob = {
      id: crypto.randomUUID(), pct: 0, listeners: new Set(),
      timer: setInterval(() => {
        if (job.pct >= 100) {
          if (downloadFails) return endGpuJob({ type: 'error', message: 'Not enough disk space: 11.8 GB needed, 5.0 GB free' })
          return endGpuJob({ type: 'done' })
        }
        job.pct = Math.min(100, job.pct + 25)
        job.listeners.forEach(listener => listener(job.pct < 100 ? { type: 'progress', phase: 'download', pct: job.pct } : { type: 'progress', phase: 'install' }))
      }, downloadStepMs),
    }
    gpuJob = job
    gpu = { ...gpu, state: 'downloading' }
    return job.id
  }

  const emit = (event: QueueUpdate) => {
    if (event.type === 'snapshot') queue = event
    for (const listener of listeners) listener(structuredClone(event))
  }

  // As the backend: a recording pauses a running queue and stops its job, and gives back
  // only the pause it made itself; when it stops, it is queued first, then let go.
  const startRecording = (request: RecordingStart): LiveRecording => {
    if (queue.recording) throw new ApiError(409, 'A recording is already in progress')
    const whisperModel = request.whisper_model ?? 'large-v3'
    const language = request.language && request.language !== 'auto' ? request.language : null
    const missing = missingModelError(models, whisperModel, language, request.diarize ?? true)
    if (missing) throw missing
    if (!request.mic && !request.system) throw new ApiError(400, 'Turn on the microphone or system audio to record.')
    if (request.mic && request.mic_device === BROKEN_MIC) throw new ApiError(400, BROKEN_MIC_ERROR)
    if (request.mic && request.mic_device === DENIED_MIC) throw deniedMic()
    if (request.system && request.system_source === BROKEN_SOURCE) throw new ApiError(400, BROKEN_SOURCE_ERROR)
    const recording: LiveRecording = {
      phase: 'live',
      title: request.title,
      started_at: Date.now() / 1000,
      job_id: crypto.randomUUID(),
      // As the backend: a model not downloaded leaves the recording without live text.
      live: !request.live_model ? null
        : models.some(m => m.id === request.live_model && m.kind === 'whisper' && m.installed)
          ? { state: 'on', error: null } : { state: 'model_missing', error: null },
      mic: { on: request.mic, device: request.mic_device ?? null, available: true },
      // As the backend: system audio not asked for can be turned on later only if there is any.
      system: { on: request.system, device: request.system_source ?? null, available: request.system || captureSources.length > 0 },
    }
    recordingJob = { title: request.title, whisperModel, language, diarize: request.diarize ?? true }
    if (recording.live?.state === 'on') speakLive(recording.started_at ?? Date.now() / 1000)
    emit(queue.paused
      ? { ...queue, recording }
      : {
        ...queue,
        recording,
        paused: true,
        paused_by_recording: true,
        running_job_id: null,
        step: null,
        progress: null,
        jobs: queue.jobs.map(j => (j.status === 'running' ? { ...j, status: 'waiting' } : j)),
      })
    return recording
  }
  let recordingJob: { title: string; whisperModel: string; language: string | null; diarize: boolean } | null = null

  // As the light pass of the backend: a phrase of the planning call every couple of
  // seconds, on the recording's time line, until the recording stops.
  let liveTimer: ReturnType<typeof setInterval> | null = null
  let liveText: TextFragment[] = []
  const liveTexts = new Map<string, TextFragment[]>()
  const speakLive = (startedAt: number) => {
    liveText = []
    let next = 0
    liveTimer = setInterval(() => {
      const segment = PLANNING_CALL.segments[next % PLANNING_CALL.segments.length]
      const at = Math.max(0, Date.now() / 1000 - startedAt - 2)
      const fragment = { start: at, end: at + 2, text: segment.text }
      emit({ type: 'text_fragments', owner: { recording: true }, at: liveText.length, fragments: [fragment], reset: false })
      liveText = [...liveText, fragment]
      next += 1
    }, 2400)
  }
  const stopSpeaking = () => {
    if (liveTimer) clearInterval(liveTimer)
    liveTimer = null
  }

  const stopRecording = (): LiveRecording => {
    if (queue.recording?.phase !== 'live' || !recordingJob) throw new ApiError(409, 'No recording is in progress')
    const stopping: LiveRecording = { ...queue.recording, phase: 'stopping' }
    const { title, whisperModel, language, diarize } = recordingJob
    const jobId = queue.recording.job_id
    const startedAt = queue.recording.started_at
    const text = queue.recording.live ? liveText : null
    recordingJob = null
    stopSpeaking()
    emit({ ...queue, recording: stopping })
    setTimeout(() => {
      if (text) liveTexts.set(jobId, text)
      if (text?.length) emit({ type: 'text_fragments', owner: { recording: true }, at: 0, fragments: [], reset: true })
      const job: QueueJob = {
        id: jobId,
        audio_path: `${RECORDINGS_DIR}/sonorus-rec-${crypto.randomUUID()}.wav`,
        title,
        whisper_model: whisperModel,
        language,
        diarize,
        kind: 'transcribe',
        transcript_id: null,
        status: 'waiting',
        error: null,
        error_code: null,
        error_language: null,
        created_at: new Date().toISOString().slice(0, 19),
        // As the backend: when the recording started and was stopped.
        started_at: startedAt === null ? null : new Date(startedAt * 1000).toISOString(),
        ended_at: new Date().toISOString(),
        has_live_text: text !== null,
      }
      const resume = queue.paused_by_recording && queue.start_mode === 'auto'
      emit({ ...queue, jobs: [...queue.jobs, job], recording: null, paused_by_recording: false, paused: resume ? false : queue.paused })
    }, 0)
    return stopping
  }

  // As the backend: a muted source stops its capture, a source on starts one, which
  // the broken devices refuse; then it stays off and the recording goes on.
  const setRecordingSource = (kind: RecordingSourceKind, change: RecordingSourceChange): LiveRecording => {
    const live = queue.recording
    if (live?.phase !== 'live') throw new ApiError(409, 'No recording is in progress')
    const source = live[kind]
    if (change.on && !source.available) throw new ApiError(400, 'No system audio can be recorded on this computer.')
    const device = 'device' in change ? change.device ?? null : source.device
    const on = change.on ?? source.on
    const denied = kind === 'mic' && device === DENIED_MIC
    const broken = (kind === 'mic' && device === BROKEN_MIC) || (kind === 'system' && device === BROKEN_SOURCE) || denied
    const restarts = on && (!source.on || device !== source.device)
    const recording: LiveRecording = { ...live, [kind]: { ...source, device, on: on && !(restarts && broken) } }
    emit({ ...queue, recording })
    if (restarts && denied) throw deniedMic()
    if (restarts && broken) throw new ApiError(400, kind === 'mic' ? BROKEN_MIC_ERROR : BROKEN_SOURCE_ERROR)
    return recording
  }

  // Made-up levels ten times a second: speech in syllables on the microphone, steady
  // sound on system audio, nothing from a source that is off.
  const subscribeRecordingLevels = (listener: (levels: RecordingLevels) => void) => {
    let tick = 0
    const id = setInterval(() => {
      const live = queue.recording
      if (live?.phase !== 'live') return
      tick += 1
      const syllable = Math.sin((tick / 2.6) * Math.PI)
      listener({
        mic: live.mic.on ? (syllable > 0 && tick % 40 < 30 ? -32 + syllable * 22 : -55) : null,
        system: live.system.on ? -22 + Math.sin(tick / 4) * 6 : null,
      })
    }, 100)
    return () => clearInterval(id)
  }

  // A job over a finished recording, at the end of the queue.
  const queueOver = (found: Transcript, job: Pick<QueueJob, 'kind' | 'whisper_model' | 'language' | 'diarize'>): QueueJob => {
    const added: QueueJob = {
      id: crypto.randomUUID(),
      audio_path: found.audio_path,
      title: listItem(found.id)?.title ?? found.title ?? 'Recording',
      ...job,
      transcript_id: found.id,
      status: 'waiting',
      error: null,
      error_code: null,
      error_language: null,
      created_at: new Date().toISOString().slice(0, 19),
      started_at: null,
      ended_at: null,
      has_live_text: false,
    }
    emit({ ...queue, jobs: [...queue.jobs, added] })
    return added
  }

  const client: ApiClient = {
    now: () => new Date(FIXTURE_NOW),
    listTranscripts: () => answer(() => data.transcripts.map(t => {
      // A recording given in full says itself whether it has speakers and speech.
      const detail = data.details.find(d => d.id === t.id)
      return { ...t, has_note: notes.has(t.id), ...(detail ? { diarized: detail.diarized, has_speech: detail.segments.length > 0, language: detail.language } : {}) }
    })),
    getTranscript: id => answer(() => transcript(id)),
    getAudioUrl: ({ id, segments }) => {
      if (noAudio) return null
      if (!audioUrls.has(id)) audioUrls.set(id, createTestAudioUrl(segments))
      return audioUrls.get(id)!
    },
    getWaveform: (id, stretch) => answer(() => {
      const found = transcript(id)
      if (noAudio) throw new ApiError(404, 'Audio file not found')
      return fixtureLevels(found.segments, stretch)
    }),
    getJobLiveText: jobId => answer(() => {
      if (!queue.jobs.some(j => j.id === jobId)) throw new ApiError(404, 'Job not found')
      return liveTexts.get(jobId) ?? []
    }),
    getJobWaveform: (_jobId, bars) => answer(() => {
      // Every job of the fixtures is a recording of the length of the planning call.
      const duration = PLANNING_CALL.segments.at(-1)?.end ?? 60
      return { levels: fixtureLevels(PLANNING_CALL.segments, { bars, start: 0, end: duration }), duration }
    }),
    listCalendarEvents: (from, to) => answer(() => calendarEvents
      .filter(e => instant(e.start) < instant(to) && instant(e.end) > instant(from))
      .sort((a, b) => instant(a.start) - instant(b.start))),
    linkEvent: (id, key) => answer(() => {
      transcript(id)
      const found = calendarEvents.find(e => e.calendar_id === key.calendar_id && e.uid === key.uid && instant(e.start) === instant(key.start))
      if (!found) throw new ApiError(409, 'The event is not in the calendars any more')
      const event: RecordingEvent = { ...structuredClone(found), calendar_name: calendars.find(c => c.id === found.calendar_id)?.name || 'Calendar' }
      setEvent(id, event)
      return structuredClone(event)
    }),
    unlinkEvent: id => answer(() => { setEvent(id, null) }),
    updateTranscriptTitle: (id, title) => answer(() => {
      transcript(id).title = title
      const item = listItem(id)
      if (item) item.title = title
    }),
    markTranscriptOpened: id => answer(() => {
      transcript(id)
      const item = listItem(id)
      if (item) item.opened = true
    }),
    setTranscriptsOpened: (ids, opened) => answer(() => {
      for (const id of ids) {
        const item = listItem(id)
        if (item) item.opened = opened
      }
    }),
    setTranscriptsPinned: (ids, pin) => answer(() => {
      const items = [...new Set(ids)].map(listItem).filter(item => item !== undefined)
      if (!pin) {
        for (const item of items) item.pinned = null
        return
      }
      const fresh = items.filter(item => item.pinned == null)
      const places = data.transcripts.flatMap(t => (t.pinned == null ? [] : [t.pinned]))
      const top = places.length ? Math.min(...places) : 0
      fresh.forEach((item, i) => { item.pinned = top - fresh.length + i })
    }),
    reorderPinned: ids => answer(() => {
      const current = new Set(pinnedNow())
      if (ids.length !== current.size || new Set(ids).size !== ids.length || !ids.every(id => current.has(id))) {
        throw new ApiError(409, 'The pinned recordings changed: read them again', 'pin_order_stale')
      }
      ids.forEach((id, i) => { listItem(id)!.pinned = i })
    }),
    deleteTranscripts: ids => answer(() => {
      data.details = data.details.filter(t => !ids.includes(t.id))
      data.transcripts = data.transcripts.filter(t => !ids.includes(t.id))
      for (const id of ids) {
        notes.delete(id)
        highlights.delete(id)
      }
    }),
    getNote: id => answer(() => {
      transcript(id)
      return notes.get(id) ?? { content: null, updated_at: null, version: null, writer: null }
    }),
    saveNote: (id, content, version) => answer(() => writeNote(id, content, version, EDITOR_WRITER)!),
    deleteNote: (id, version) => answer(() => {
      writeNote(id, null, version ?? undefined, EDITOR_WRITER)
    }),
    subscribeAppEvents: listener => {
      appListeners.add(listener)
      // As the backend: connected first, later, never during the subscribe.
      const hello = scenario === 'default' || scenario === 'empty'
        ? setTimeout(() => listener({ type: 'connected' }), 0)
        : undefined
      return () => {
        clearTimeout(hello)
        appListeners.delete(listener)
      }
    },
    updateSegmentText: (id, start, text) => answer(() => {
      const found = segmentAt(id, start)
      // The text the job wrote, kept from the first change, as the backend's text_auto.
      const key = `${id}:${start}`
      if (!jobTexts.has(key)) jobTexts.set(key, found.text)
      found.text_edited = text !== jobTexts.get(key)
      if (!found.text_edited) jobTexts.delete(key)
      dropWordsOf(id, start, () => { found.text = text })
      countEdits(id)
    }),
    deleteSegment: (id, start) => answer(() => {
      const found = transcript(id)
      segmentAt(id, start)
      dropWordsOf(id, start, () => { found.segments = found.segments.filter(s => s.start !== start) })
      countEdits(id)
    }),
    listHighlights: id => answer(() => highlightsOf(id)),
    addHighlight: (id, from, to) => answer(() => {
      const [a, b] = wordsOf(id, from, to)
      refuseIfBusy(id)
      const stored = storeSpans(id, addSpan(highlights.get(id) ?? [], a, b).spans)
      return { id: stored.find(span => span.first <= a && a <= span.last)!.id!, highlights: highlightsOf(id) }
    }),
    removeHighlightWords: (id, from, to) => answer(() => {
      const [a, b] = wordsOf(id, from, to)
      refuseIfBusy(id)
      storeSpans(id, removeSpan(highlights.get(id) ?? [], a, b))
      return highlightsOf(id)
    }),
    setHighlightComment: (id, highlightId, comment) => answer(() => {
      transcript(id)
      refuseIfBusy(id)
      const spans = highlights.get(id) ?? []
      if (!spans.some(span => span.id === highlightId)) throw new ApiError(404, 'Highlight not found')
      highlights.set(id, spans.map(span => (span.id === highlightId ? { ...span, comment: comment?.trim() ? comment : null } : span)))
    }),
    deleteHighlight: (id, highlightId) => answer(() => {
      transcript(id)
      refuseIfBusy(id)
      const spans = highlights.get(id) ?? []
      if (!spans.some(span => span.id === highlightId)) throw new ApiError(404, 'Highlight not found')
      highlights.set(id, spans.filter(span => span.id !== highlightId))
    }),
    assignSpeaker: assignment => answer(() => assign(assignment)),
    undoSpeakerAssignment: request => answer(() => undo(request)),
    getSpeakerCandidates: id => answer(() => {
      transcript(id)
      return data.candidates[id] ?? {}
    }),
    confirmPossibleMatch: (id, speakerId) => answer(() => confirm(id, speakerId)),
    unconfirmPossibleMatch: (id, speakerId) => answer(() => unconfirm(id, speakerId)),
    search: params => answer(() => fixtureSearch({
      transcripts: data.transcripts, details: data.details, speakers: data.speakers,
      notes: new Map([...notes].map(([id, note]) => [id, note.content])),
    }, params)),
    listSpeakers: () => answer(() => data.speakers),
    createSpeaker: ({ name, handle, color_index }) => answer(() => createNamed(name.trim(), handle, color_index, 0)),
    updateSpeaker: (id, update) => answer(() => {
      const found = speaker(id)
      const handle = update.handle == null ? null : update.handle.trim() ? checkHandle(update.handle, id) : ''
      if (handle != null && !(update.name ?? found.name)) throw new ApiError(400, 'Give the speaker a name first.', 'handle_needs_name')
      const emails = update.emails == null ? null : [...new Set(update.emails.map(e => checkEmail(e, id, !!(update.name ?? found.name))))].sort()
      if (emails) found.emails = emails
      if (update.name != null) {
        found.name = update.name
        if (!found.handle_manual) found.handle = autoHandle(update.name, id)
      }
      if (update.color_index != null) found.color_index = update.color_index
      if (handle === '') Object.assign(found, { handle: autoHandle(found.name!, id), handle_manual: false })
      else if (handle != null) Object.assign(found, { handle, handle_manual: true })
      return found
    }),
    getHandleSuggestion: (name, exclude) => answer(() => autoHandle(name, exclude)),
    getHandleFormat: () => answer(() => handleFormat),
    setHandleFormat: format => answer(() => {
      handleFormat = format
      return handleFormat
    }),
    listCalendars: () => answer(() => calendars),
    renameCalendar: (id, name) => answer(() => {
      const found = calendars.find(c => c.id === id)
      if (!found) throw new ApiError(404, 'No such calendar')
      if (!name.trim()) throw new ApiError(422, 'A calendar needs a name')
      found.name = name.trim()
      tellApp({ type: 'calendars_changed' })
      return found
    }),
    getMcpEnabled: () => answer(() => mcpEnabled),
    setMcpEnabled: enabled => answer(() => {
      mcpEnabled = enabled
      return mcpEnabled
    }),
    getSpeakerSample: (id, transcriptId) => answer(() => {
      speaker(id)
      // The recordings with all their segments first, as before the others had any.
      const ids = [...new Set([...data.details.map(t => t.id), ...data.transcripts.map(t => t.id)])]
      const source = ids.map(tid => ({ id: tid })).filter(t => (transcriptId === undefined || t.id === transcriptId) && hasAudio(t.id))
      for (const t of source) {
        const found = recordingSegments(t.id).find(s => effectiveSpeaker(s) === id)
        const audioPath = data.details.find(d => d.id === t.id)?.audio_path ?? `/fixtures/${t.id}.wav`
        if (found) return { transcript_id: t.id, audio_path: audioPath, start: found.start, end: found.end, text: found.text }
      }
      throw new ApiError(404, 'No audio available for this speaker')
    }),
    listSpeakerTranscripts: id => answer(() => speakerTranscripts(id)),
    deleteSpeaker: id => answer(() => deleteSpeaker(id)),
    mergeSpeaker: (id, intoId) => answer(() => mergeSpeaker(id, intoId)),
    // Kept as a data URL, so an img shows it without a server.
    setSpeakerPhoto: async (id, photo) => {
      const url = await readAsDataUrl(photo)
      return answer(() => {
        const found = speaker(id)
        if (!found.name) throw new ApiError(400, 'Give the speaker a name first.', 'photo_needs_name')
        return Object.assign(found, { photo: `${crypto.randomUUID().replaceAll('-', '')}.jpg`, photo_url: url })
      })
    },
    removeSpeakerPhoto: id => answer(() => Object.assign(speaker(id), { photo: null, photo_url: null })),
    getRecordingAudioUrl: id => {
      if (!hasAudio(id) || !data.transcripts.some(t => t.id === id)) return null
      if (!audioUrls.has(id)) audioUrls.set(id, createTestAudioUrl(recordingSegments(id)))
      return audioUrls.get(id)!
    },
    listModels: () => answer(() => models),
    getModelsFolder: () => answer(() => {
      // The bundled diarization model is not in it: it comes with the app.
      modelsFolderMade ||= models.some(model => model.installed && !('bundled' in model && model.bundled))
      return { path: FIXTURE_MODELS_DIR, exists: modelsFolderMade }
    }),
    startModelDownload: modelId => answer(() => startDownload(modelId)),
    resetData: () => answer(() => {
      if (queue.running_job_id) throw new ApiError(409, 'A transcription is in progress')
      const summary = { transcripts: data.transcripts.length, speakers: data.speakers.length, files: data.transcripts.length }
      data.transcripts = []
      data.details = []
      data.speakers = []
      data.candidates = {}
      mcpEnabled = false
      setUseGpu(true)
      calendars = calendars.map(c => ({ ...c, events: 0, refreshed_at: null, error: null }))
      calendarEvents = []
      if (calendars.length) tellApp({ type: 'calendars_changed' })
      return summary
    }),
    getGpuStatus: () => answer(() => gpu),
    setUseGpu: useGpu => answer(() => setUseGpu(useGpu)),
    startGpuDownload: () => answer(startGpuJob),
    cancelGpuDownload: jobId => answer(() => {
      if (gpuJob?.id !== jobId) throw new ApiError(404, `No active GPU download '${jobId}'`)
      endGpuJob({ type: 'cancelled' })
    }),
    watchGpuDownload: (jobId, listener) => {
      if (gpuJob?.id !== jobId) {
        listener({ type: 'error', message: 'Unknown job' })
        return () => {}
      }
      const job = gpuJob
      job.listeners.add(listener)
      return () => job.listeners.delete(listener)
    },
    removeGpuPack: () => answer(() => {
      if (gpuJob) throw new ApiError(409, 'Cancel the download first')
      if (gpu.state === 'pending_restart' && gpu.pending === 'install') gpu = { ...gpu, state: 'not_installed', pending: null }
      else if (gpu.state === 'active' || gpu.state === 'error' || gpu.state === 'stale') gpu = { ...gpu, state: 'pending_restart', pending: 'remove' }
      else throw new ApiError(404, 'No GPU pack installed')
    }),
    requestGpuRestart: () => answer(() => {
      if (gpu.state !== 'pending_restart') throw new ApiError(409, 'Nothing to apply')
      if (queue.running_job_id) return { status: 'waiting' as const, reason: 'transcription' as const }
      // The restart the app asks for next applies the change.
      gpu = gpu.pending === 'remove'
        ? { ...gpu, state: 'not_installed', pending: null, cuda_available: false, device: 'cpu', torch: '2.8.0+cpu' }
        : { ...gpu, state: 'active', pending: null, cuda_available: true, device: gpu.use_gpu ? 'cuda' : 'cpu', torch: '2.8.0+cu128' }
      return { status: 'ready' as const }
    }),
    deleteModel: modelId => answer(() => {
      const model = models.find(m => m.id === modelId)
      if (!model) throw new ApiError(422, `Unknown model '${modelId}'`)
      if (model.kind === 'diarization') throw new ApiError(400, `Model "${modelId}" is part of Sonorus: it is not downloaded or deleted.`)
      const running = queue.jobs.find(job => job.id === queue.running_job_id)
      if (running && [running.whisper_model, running.language].includes(modelId)) {
        throw new ApiError(409, 'In use by the running transcription')
      }
      if (!model.installed) throw new ApiError(404, `Model "${modelId}" is not installed`)
      model.installed = false
    }),
    cancelModelDownload: (_modelId, jobId) => answer(() => {
      if (!downloads.has(jobId)) throw new ApiError(404, `No active download job '${jobId}'`)
      endDownload(jobId, { type: 'cancelled' })
    }),
    watchModelDownload: (jobId, listener) => {
      const download = downloads.get(jobId)
      if (!download) {
        const unknown = setTimeout(() => listener({ type: 'error', message: 'Unknown job' }), 0)
        return () => clearTimeout(unknown)
      }
      download.listeners.add(listener)
      return () => download.listeners.delete(listener)
    },
    getQueue: () => answer(() => queue),
    startQueue: () => answer(() => {
      emit({ ...queue, paused: false, paused_by_recording: false })
      return queue
    }),
    // As in the backend, the running job is stopped and waits again at its place.
    pauseQueue: () => answer(() => {
      emit({
        ...queue,
        paused: true,
        paused_by_recording: false,
        running_job_id: null,
        step: null,
        progress: null,
        jobs: queue.jobs.map(j => (j.status === 'running' ? { ...j, status: 'waiting' } : j)),
      })
      return queue
    }),
    reorderQueue: jobIds => answer(() => {
      const current = new Set(queue.jobs.map(j => j.id))
      if (jobIds.length !== current.size || new Set(jobIds).size !== jobIds.length || !jobIds.every(id => current.has(id))) {
        throw new ApiError(400, 'job_ids must list every job in the queue exactly once')
      }
      emit({ ...queue, jobs: jobIds.map(id => queue.jobs.find(j => j.id === id)!) })
      return queue
    }),
    deleteQueueJob: jobId => answer(() => {
      if (!queue.jobs.some(j => j.id === jobId)) throw new ApiError(404, 'Job not found')
      const running = queue.running_job_id === jobId
      emit({
        ...queue,
        ...(running ? { running_job_id: null, step: null } : {}),
        jobs: queue.jobs.filter(j => j.id !== jobId),
      })
    }),
    deleteQueueJobs: jobIds => answer(() => {
      const gone = new Set(jobIds.filter(id => queue.jobs.some(j => j.id === id)))
      const running = queue.running_job_id !== null && gone.has(queue.running_job_id)
      emit({
        ...queue,
        ...(running ? { running_job_id: null, step: null } : {}),
        jobs: queue.jobs.filter(j => !gone.has(j.id)),
      })
      return gone.size
    }),
    addQueueJob: ({ audioPath, whisperModel, language, title, diarize = true }) => answer(() => {
      const missing = missingModelError(models, whisperModel, language, diarize)
      if (missing) throw missing
      const job: QueueJob = {
        id: crypto.randomUUID(),
        audio_path: audioPath,
        title: title || audioPath.replace(/^.*[\\/]/, '').replace(/\.[^.]*$/, ''),
        whisper_model: whisperModel ?? 'large-v3',
        language,
        diarize,
        kind: 'transcribe',
        transcript_id: null,
        status: 'waiting',
        error: null,
        error_code: null,
        error_language: null,
        created_at: new Date().toISOString().slice(0, 19),
        started_at: null,
        ended_at: null,
        has_live_text: false,
      }
      emit({ ...queue, jobs: [...queue.jobs, job] })
      return job
    }),
    transcribeAgain: (transcriptId, { whisperModel, language, diarize = true }) => answer(() => {
      const found = transcript(transcriptId)
      if (queue.jobs.some(j => j.transcript_id === transcriptId)) {
        throw new ApiError(409, 'This recording is in the transcription queue already.', 'transcript_busy')
      }
      const missing = missingModelError(models, whisperModel, language, diarize)
      if (missing) throw missing
      return queueOver(found, { kind: 'transcribe_again', whisper_model: whisperModel ?? 'large-v3', language, diarize })
    }),
    identifySpeakers: transcriptId => answer(() => {
      const found = transcript(transcriptId)
      if (found.diarized) throw new ApiError(409, 'Speakers of this recording were identified already.', 'transcript_already_diarized')
      if (queue.jobs.some(j => j.transcript_id === transcriptId)) {
        throw new ApiError(409, 'This recording is in the transcription queue already.', 'transcript_busy')
      }
      const missing = missingModelError(models, null, found.language, true)
      if (missing) throw missing
      return queueOver(found, { kind: 'identify_speakers', whisper_model: '', language: found.language, diarize: true })
    }),
    // Every recording is checked before any job is added, as the backend does.
    transcribeAgainMany: (transcriptIds, { whisperModel, language, diarize = true }) => answer(() => {
      const missing = missingModelError(models, whisperModel, language, diarize)
      if (missing) throw missing
      const found = [...new Set(transcriptIds)].map(transcript)
      const busy = found.find(t => queue.jobs.some(j => j.transcript_id === t.id))
      if (busy) throw new ApiError(409, `"${listItem(busy.id)?.title ?? busy.title}" is in the transcription queue already.`, 'transcript_busy')
      return found.map(t => queueOver(t, { kind: 'transcribe_again', whisper_model: whisperModel ?? 'large-v3', language, diarize }))
    }),
    identifySpeakersMany: transcriptIds => answer(() => {
      const found = [...new Set(transcriptIds)].map(transcript)
      const named = (t: Transcript) => `"${listItem(t.id)?.title ?? t.title}"`
      const diarized = found.find(t => t.diarized)
      if (diarized) throw new ApiError(409, `Speakers of ${named(diarized)} were identified already.`, 'transcript_already_diarized')
      const busy = found.find(t => queue.jobs.some(j => j.transcript_id === t.id))
      if (busy) throw new ApiError(409, `${named(busy)} is in the transcription queue already.`, 'transcript_busy')
      for (const t of found) {
        const missing = missingModelError(models, null, t.language, true)
        if (missing) throw missing
      }
      return found.map(t => queueOver(t, { kind: 'identify_speakers', whisper_model: '', language: t.language, diarize: true }))
    }),
    updateQueueJob: (jobId, update) => answer(() => {
      const job = queue.jobs.find(j => j.id === jobId)
      if (!job) throw new ApiError(404, 'Job not found')
      const installed = (id: string) => models.some(model => model.id === id && model.installed)
      if (update.whisper_model && !installed(update.whisper_model)) {
        throw new ApiError(400, `Whisper model "${update.whisper_model}" is not installed. Download it in Settings.`)
      }
      const language = update.language === 'auto' ? null : update.language
      if (language && models.some(model => model.kind === 'alignment' && model.id === language && !model.installed)) {
        throw new ApiError(400, `Alignment model for language "${language}" is not installed. Download it in Settings.`)
      }
      if (job.status === 'running') throw new ApiError(409, 'This job has started and can no longer be changed.', 'job_running')
      const updated: QueueJob = {
        ...job,
        ...(update.title != null ? { title: update.title } : {}),
        ...(update.whisper_model != null ? { whisper_model: update.whisper_model } : {}),
        ...(update.language !== undefined ? { language } : {}),
      }
      emit({ ...queue, jobs: queue.jobs.map(j => (j.id === jobId ? updated : j)) })
      return updated
    }),
    setQueueStartMode: startMode => answer(() => {
      emit({ ...queue, start_mode: startMode })
      return queue
    }),
    retryQueueJob: jobId => answer(() => {
      const job = queue.jobs.find(j => j.id === jobId)
      if (!job) throw new ApiError(404, 'Job not found')
      if (job.status !== 'failed') throw new ApiError(409, 'Only a failed job can be retried')
      const missing = missingModelError(models, job.whisper_model, job.language)
      if (missing) throw missing
      const waiting: QueueJob = { ...job, status: 'waiting', error: null, error_code: null, error_language: null }
      emit({ ...queue, jobs: [...queue.jobs.filter(j => j.id !== jobId), waiting] })
      return waiting
    }),
    listCaptureSources: () => answer(() => [...captureSources]),
    listMicInputs: () => answer(() => [...micInputs]),
    getMicWatch: () => answer(() => ({ ...micWatch })),
    startRecording: request => answer(() => startRecording(request)),
    stopRecording: () => answer(() => stopRecording()),
    setRecordingSource: (kind, change) => answer(() => setRecordingSource(kind, change)),
    subscribeRecordingLevels,
    subscribeQueueEvents: (listener, onConnection) => {
      listeners.add(listener)
      if (onConnection) connectionListeners.add(onConnection)
      // A real connection answers later too, never during the subscribe. Stays
      // silent when the scenario says the backend is not there.
      const hello = scenario === 'default' || scenario === 'empty'
        ? setTimeout(() => listener(structuredClone(queue)), 0)
        : undefined
      return () => {
        clearTimeout(hello)
        listeners.delete(listener)
        if (onConnection) connectionListeners.delete(onConnection)
      }
    },
  }

  return {
    ...client,
    ...overrides,
    setCalendarEvents: next => {
      calendarEvents = structuredClone(next)
      tellApp({ type: 'calendars_changed' })
    },
    setCalendars: next => {
      calendars = structuredClone(next)
      tellApp({ type: 'calendars_changed' })
    },
    writeNoteElsewhere: (id, content, { writer = AGENT_WRITER, unheard = false } = {}) => (
      writeNote(id, content, undefined, writer, !unheard)?.version ?? null
    ),
    setConnected: connected => {
      connectionListeners.forEach(listener => listener(connected))
      if (connected) tellApp({ type: 'connected' })
    },
    playEvents: script => {
      let timer: ReturnType<typeof setTimeout>
      const play = (index: number) => {
        const step = script.steps[index]
        if (!step) return
        timer = setTimeout(() => {
          if (step.event.type === 'job_done' && script.result) {
            data.transcripts = [structuredClone(script.result.item), ...data.transcripts]
            data.details.push(structuredClone(script.result.transcript))
          }
          emit(step.event)
          play(index + 1)
        }, step.afterMs)
      }
      play(0)
      return () => clearTimeout(timer)
    },
  }
}
