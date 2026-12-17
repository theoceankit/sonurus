import createClient from 'openapi-fetch'
import { ApiError, type ApiClient, type SpeakerAssignment, type SpeakerUndo } from './client'
import { watchGpuDownload, type GpuRestartAnswer } from './gpu-events'
import { watchModelDownload } from './model-download-events'
import { connectAppEvents } from './app-events'
import { connectEventSocket } from './event-socket'
import { connectQueueEvents } from './queue-events'
import type { paths } from './schema.gen'
import type { RecordingLevels, RefusalCode, Speaker } from './types'

const API_BASE = 'http://localhost:8000'
// Who the app's own note writes come from.
const EDITOR = { kind: 'editor' } as const

type BackendClientOptions = {
  baseUrl?: string
  fetch?: typeof fetch
  WebSocketImpl?: typeof WebSocket
}

type ApiResult<T> = { data?: T; error?: unknown; response: Response }

// FastAPI sends detail as a string, or as a list for a request it rejected.
function errorMessage(error: unknown, status: number): string {
  const detail = (error as { detail?: unknown } | undefined)?.detail
  if (typeof detail === 'string' && detail) return detail
  if (Array.isArray(detail) && typeof detail[0]?.msg === 'string') return detail[0].msg
  return `Server error ${status}`
}

function refusalCode(error: unknown): RefusalCode | null {
  const code = (error as { code?: unknown } | undefined)?.code
  return typeof code === 'string' ? code as RefusalCode : null
}

async function send<T>(request: Promise<ApiResult<T>>): Promise<T> {
  let result: ApiResult<T>
  try {
    result = await request
  } catch (err) {
    throw new ApiError(0, err instanceof Error ? err.message : String(err))
  }
  if (!result.response.ok) throw new ApiError(result.response.status, errorMessage(result.error, result.response.status), refusalCode(result.error))
  return result.data as T
}

export function createBackendClient(options: BackendClientOptions = {}): ApiClient {
  const baseUrl = options.baseUrl ?? API_BASE
  const http = createClient<paths>({ baseUrl, fetch: options.fetch })
  const transcript = (transcript_id: number) => ({ params: { path: { transcript_id } } })
  const segment = (transcript_id: number, start: number) => ({ params: { path: { transcript_id, start } } })
  // photo changes with every upload, so the address is new for a new photo.
  const withPhotoUrl = (speaker: Speaker): Speaker => ({
    ...speaker,
    photo_url: speaker.photo ? `${baseUrl}/speakers/${encodeURIComponent(speaker.id)}/photo?v=${encodeURIComponent(speaker.photo)}` : null,
  })
  const speakerPath = (speaker_id: string) => ({ params: { path: { speaker_id } } })

  const assignSpeaker = async ({ transcriptId, segmentStarts, target }: SpeakerAssignment) => {
    const speaker = 'id' in target
      ? { speaker_id: target.id }
      : {
          speaker_name: target.name,
          ...(target.colorIndex != null ? { color_index: target.colorIndex } : {}),
          ...(target.handle != null ? { speaker_handle: target.handle } : {}),
        }
    const { speaker_id: speakerId, email_added: emailAdded, edited_segment_starts: editedSegmentStarts } = await send(http.POST('/transcripts/{transcript_id}/speaker-assignments', {
      ...transcript(transcriptId),
      body: { segment_starts: [...segmentStarts], ...speaker, ...(target.email ? { speaker_email: target.email } : {}) },
    }))
    return { speakerId, emailAdded, editedSegmentStarts }
  }

  const undoSpeakerAssignment = ({ transcriptId, segmentStarts, speakerId, createdSpeakerId, addedEmail, editedSegmentStarts }: SpeakerUndo) =>
    send(http.POST('/transcripts/{transcript_id}/speaker-assignments/undo', {
      ...transcript(transcriptId),
      body: {
        segment_starts: [...segmentStarts],
        speaker_id: speakerId,
        ...(createdSpeakerId ? { created_speaker_id: createdSpeakerId } : {}),
        ...(addedEmail ? { added_email: addedEmail } : {}),
        edited_segment_starts: [...(editedSegmentStarts ?? [])],
      },
    }))

  return {
    now: () => new Date(),
    listTranscripts: () => send(http.GET('/transcripts')),
    getTranscript: id => send(http.GET('/transcripts/{transcript_id}', transcript(id))),
    getAudioUrl: ({ id, audio_path }) => (audio_path ? `${baseUrl}/transcripts/${id}/audio` : null),
    getWaveform: async (transcript_id, query) => (
      await send(http.GET('/transcripts/{transcript_id}/waveform', { params: { path: { transcript_id }, query } }))
    ).levels,
    getJobWaveform: (job_id, bars) => send(http.GET('/queue/jobs/{job_id}/waveform', { params: { path: { job_id }, query: { bars } } })),
    getJobLiveText: async job_id => (await send(http.GET('/queue/jobs/{job_id}/live-text', { params: { path: { job_id } } }))).fragments,
    updateTranscriptTitle: (id, title) => send(http.PATCH('/transcripts/{transcript_id}', { ...transcript(id), body: { title } })),
    markTranscriptOpened: id => send(http.POST('/transcripts/{transcript_id}/opened', transcript(id))),
    setTranscriptsOpened: (ids, opened) => send(http.POST('/transcripts/opened', { body: { ids, opened } })),
    setTranscriptsPinned: (ids, pinned) => send(http.POST('/transcripts/pinned', { body: { ids, pinned } })),
    reorderPinned: ids => send(http.PUT('/transcripts/pinned/order', { body: { ids: [...ids] } })),
    deleteTranscripts: ids => send(http.POST('/transcripts/delete', { body: { ids } })),
    getNote: id => send(http.GET('/transcripts/{transcript_id}/note', transcript(id))),
    saveNote: (id, content, version) => send(http.PUT('/transcripts/{transcript_id}/note', {
      ...transcript(id), body: { content, version, writer: EDITOR },
    })),
    deleteNote: (id, version) => send(http.DELETE('/transcripts/{transcript_id}/note', {
      params: { path: { transcript_id: id }, query: { ...(version !== null && { version }), writer_kind: EDITOR.kind } },
    })),
    updateSegmentText: (id, start, text) => send(http.PATCH('/transcripts/{transcript_id}/segments/{start}/text', { ...segment(id, start), body: { text } })),
    deleteSegment: (id, start) => send(http.DELETE('/transcripts/{transcript_id}/segments/{start}', segment(id, start))),
    listHighlights: id => send(http.GET('/transcripts/{transcript_id}/highlights', transcript(id))),
    addHighlight: (id, from, to) => send(http.POST('/transcripts/{transcript_id}/highlights', { ...transcript(id), body: { from, to } })),
    removeHighlightWords: (id, from, to) => send(http.POST('/transcripts/{transcript_id}/highlights/remove', { ...transcript(id), body: { from, to } })),
    setHighlightComment: (transcript_id, highlight_id, comment) => send(http.PATCH('/transcripts/{transcript_id}/highlights/{highlight_id}', {
      params: { path: { transcript_id, highlight_id } }, body: { comment },
    })),
    deleteHighlight: (transcript_id, highlight_id) => send(http.DELETE('/transcripts/{transcript_id}/highlights/{highlight_id}', {
      params: { path: { transcript_id, highlight_id } },
    })),
    assignSpeaker,
    undoSpeakerAssignment,
    getSpeakerCandidates: id => send(http.GET('/transcripts/{transcript_id}/speaker-candidates', transcript(id))),
    confirmPossibleMatch: (transcript_id, speaker_id) => send(http.POST('/transcripts/{transcript_id}/possible-matches/{speaker_id}/confirmed', { params: { path: { transcript_id, speaker_id } } })),
    unconfirmPossibleMatch: (transcript_id, speaker_id) => send(http.DELETE('/transcripts/{transcript_id}/possible-matches/{speaker_id}/confirmed', { params: { path: { transcript_id, speaker_id } } })),
    listSpeakers: async () => (await send(http.GET('/speakers'))).map(withPhotoUrl),
    search: ({ q, speaker, from, to, sort, limit, offset }) => send(http.GET('/search', {
      params: { query: { q, ...(speaker && { speaker }), ...(from && { from }), ...(to && { to }), ...(sort && { sort }), ...(limit !== undefined && { limit }), ...(offset !== undefined && { offset }) } },
    })),
    createSpeaker: async body => withPhotoUrl(await send(http.POST('/speakers', { body }))),
    updateSpeaker: async (speaker_id, body) => withPhotoUrl(await send(http.PATCH('/speakers/{speaker_id}', { params: { path: { speaker_id } }, body }))),
    setSpeakerPhoto: async (speaker_id, photo) => withPhotoUrl(await send(http.PUT('/speakers/{speaker_id}/photo', {
      ...speakerPath(speaker_id),
      body: photo as never,
      bodySerializer: (body: unknown) => body as BodyInit,
      headers: { 'Content-Type': photo.type },
    }))),
    removeSpeakerPhoto: async speaker_id => withPhotoUrl(await send(http.DELETE('/speakers/{speaker_id}/photo', speakerPath(speaker_id)))),
    getHandleSuggestion: async (name, exclude) => (await send(http.GET('/speakers/handle-suggestion', {
      params: { query: { name, ...(exclude ? { exclude } : {}) } },
    }))).handle,
    getHandleFormat: async () => (await send(http.GET('/speakers/handle-format'))).format,
    setHandleFormat: async format => (await send(http.PUT('/speakers/handle-format', { body: { format } }))).format,
    getMcpEnabled: async () => (await send(http.GET('/integrations/mcp'))).enabled,
    setMcpEnabled: async enabled => (await send(http.PUT('/integrations/mcp', { body: { enabled } }))).enabled,
    listCalendars: () => send(http.GET('/calendars')),
    listCalendarEvents: (from, to) => send(http.GET('/calendars/events', { params: { query: { from, to } } })),
    linkEvent: (id, body) => send(http.PUT('/transcripts/{transcript_id}/event', { ...transcript(id), body })),
    unlinkEvent: id => send(http.DELETE('/transcripts/{transcript_id}/event', transcript(id))),
    renameCalendar: (calendar_id, name) => send(http.PATCH('/calendars/{calendar_id}', { params: { path: { calendar_id } }, body: { name } })),
    getSpeakerSample: (speaker_id, transcript_id) => send(http.GET('/speakers/{speaker_id}/sample', {
      params: { path: { speaker_id }, query: { transcript_id } },
    })),
    listSpeakerTranscripts: speaker_id => send(http.GET('/speakers/{speaker_id}/transcripts', { params: { path: { speaker_id } } })),
    deleteSpeaker: speaker_id => send(http.DELETE('/speakers/{speaker_id}', { params: { path: { speaker_id } } })),
    mergeSpeaker: (speaker_id, into_id) => send(http.POST('/speakers/{speaker_id}/merge', { params: { path: { speaker_id } }, body: { into_id } })),
    getRecordingAudioUrl: id => `${baseUrl}/transcripts/${id}/audio`,
    listModels: () => send(http.GET('/models')),
    getModelsFolder: () => send(http.GET('/models/folder')),
    startModelDownload: async model_id => {
      // The schema leaves the answer untyped: it is { job_id }.
      const answer = await send(http.POST('/models/{model_id}/download', { params: { path: { model_id } } }))
      return (answer as { job_id: string }).job_id
    },
    cancelModelDownload: async (model_id, job_id) => {
      await send(http.DELETE('/models/{model_id}/download/{job_id}', { params: { path: { model_id, job_id } } }))
    },
    deleteModel: async model_id => { await send(http.DELETE('/models/{model_id}', { params: { path: { model_id } } })) },
    watchModelDownload: (jobId, listener) => watchModelDownload(
      `${baseUrl.replace(/^http/, 'ws')}/ws/models/${jobId}`, listener, options.WebSocketImpl,
    ),
    getGpuStatus: () => send(http.GET('/gpu')),
    startGpuDownload: async () => {
      // The schema leaves the answer untyped: it is { job_id }.
      const answer = await send(http.POST('/gpu/download'))
      return (answer as { job_id: string }).job_id
    },
    cancelGpuDownload: async job_id => { await send(http.DELETE('/gpu/download/{job_id}', { params: { path: { job_id } } })) },
    watchGpuDownload: (jobId, listener) => watchGpuDownload(`${baseUrl.replace(/^http/, 'ws')}/ws/gpu/${jobId}`, listener, options.WebSocketImpl),
    removeGpuPack: async () => { await send(http.DELETE('/gpu/pack')) },
    requestGpuRestart: async () => (await send(http.POST('/gpu/restart'))) as GpuRestartAnswer,
    setUseGpu: use_gpu => send(http.PUT('/gpu/device', { body: { use_gpu } })),
    resetData: () => send(http.POST('/data/reset')),
    getQueue: () => send(http.GET('/queue')),
    startQueue: () => send(http.POST('/queue/start')),
    pauseQueue: () => send(http.POST('/queue/pause')),
    reorderQueue: jobIds => send(http.PUT('/queue/order', { body: { job_ids: [...jobIds] } })),
    deleteQueueJob: async job_id => {
      await send(http.DELETE('/queue/jobs/{job_id}', { params: { path: { job_id } } }))
    },
    deleteQueueJobs: async ids => (await send(http.POST('/queue/jobs/delete', { body: { ids: [...ids] } }))).deleted,
    addQueueJob: ({ audioPath, whisperModel, language, title, diarize = true }) => send(http.POST('/queue/jobs', {
      body: { audio_path: audioPath, whisper_model: whisperModel, language, diarize, ...(title ? { title } : {}) },
    })),
    transcribeAgain: (transcript_id, { whisperModel, language, diarize = true }) => send(http.POST('/transcripts/{transcript_id}/transcribe-again', {
      params: { path: { transcript_id } }, body: { whisper_model: whisperModel, language, diarize },
    })),
    identifySpeakers: transcript_id => send(http.POST('/transcripts/{transcript_id}/identify-speakers', { params: { path: { transcript_id } } })),
    transcribeAgainMany: (ids, { whisperModel, language, diarize = true }) => send(http.POST('/transcripts/transcribe-again', {
      body: { ids, whisper_model: whisperModel, language, diarize },
    })),
    identifySpeakersMany: ids => send(http.POST('/transcripts/identify-speakers', { body: { ids } })),
    updateQueueJob: (job_id, body) => send(http.PATCH('/queue/jobs/{job_id}', { params: { path: { job_id } }, body })),
    retryQueueJob: job_id => send(http.POST('/queue/jobs/{job_id}/retry', { params: { path: { job_id } } })),
    setQueueStartMode: start_mode => send(http.PUT('/queue/settings', { body: { start_mode } })),
    listCaptureSources: async () => (await send(http.GET('/audio/capture/sources'))).sources,
    listMicInputs: async () => (await send(http.GET('/audio/capture/inputs'))).inputs,
    getMicWatch: () => send(http.GET('/audio/mic-watch')),
    startRecording: body => send(http.POST('/audio/recording/start', { body: { ...body, diarize: body.diarize ?? true } })),
    stopRecording: () => send(http.POST('/audio/recording/stop')),
    setRecordingSource: (kind, body) => send(http.PATCH('/audio/recording/sources/{kind}', { params: { path: { kind } }, body })),
    subscribeRecordingLevels: listener => connectEventSocket<RecordingLevels & { type: string }>({
      url: `${baseUrl.replace(/^http/, 'ws')}/ws/recording/levels`,
      onEvent: ({ mic, system }) => listener({ mic, system }),
      WebSocketImpl: options.WebSocketImpl,
    }),
    subscribeQueueEvents: (listener, onConnection) => connectQueueEvents({
      url: `${baseUrl.replace(/^http/, 'ws')}/ws/queue`,
      onEvent: listener,
      onConnection,
      WebSocketImpl: options.WebSocketImpl,
    }),
    subscribeAppEvents: listener => connectAppEvents({
      url: `${baseUrl.replace(/^http/, 'ws')}/ws/events`,
      onEvent: listener,
      WebSocketImpl: options.WebSocketImpl,
    }),
  }
}
