import { describe, expect, test, vi } from 'vitest'
import { createBackendClient } from './backend-client'
import { ApiError } from './client'
import type { Transcript } from './types'

type Sent = { url: string; method: string; body: unknown }

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

// A client over a stub fetch; `sent` collects what it asked for.
function setup(respond: (request: Request) => Response = () => new Response(null, { status: 204 })) {
  const sent: Sent[] = []
  const fetch = vi.fn(async (input: RequestInfo | URL) => {
    const request = input as Request
    const text = await request.text()
    sent.push({ url: request.url, method: request.method, body: text ? JSON.parse(text) : undefined })
    return respond(request)
  })
  return { client: createBackendClient({ fetch: fetch as typeof globalThis.fetch }), sent }
}

describe('assignSpeaker', () => {
  test('sends the segments and an existing speaker, and answers the id', async () => {
    const { client, sent } = setup(() => json({ speaker_id: 'b', email_added: false }))
    await expect(client.assignSpeaker({ transcriptId: 7, segmentStarts: [0, 1.5], target: { id: 'b' } })).resolves.toEqual({ speakerId: 'b', emailAdded: false })
    expect(sent).toEqual([{
      url: 'http://localhost:8000/transcripts/7/speaker-assignments',
      method: 'POST',
      body: { segment_starts: [0, 1.5], speaker_id: 'b' },
    }])
  })

  test('a new speaker keeps colour 0, and has no colour when none was chosen', async () => {
    const { client, sent } = setup(() => json({ speaker_id: 'n', email_added: false }))
    await expect(client.assignSpeaker({ transcriptId: 7, segmentStarts: [0], target: { name: 'Dana', colorIndex: 0 } })).resolves.toEqual({ speakerId: 'n', emailAdded: false })
    await client.assignSpeaker({ transcriptId: 7, segmentStarts: [0], target: { name: 'Dana' } })
    expect(sent[0].body).toEqual({ segment_starts: [0], speaker_name: 'Dana', color_index: 0 })
    expect(sent[1].body).toEqual({ segment_starts: [0], speaker_name: 'Dana' })
  })
})

describe('speaker emails', () => {
  test('an assignment may give the speaker an email, and says whether it did', async () => {
    const { client, sent } = setup(() => json({ speaker_id: 'b', email_added: true }))
    await expect(client.assignSpeaker({ transcriptId: 7, segmentStarts: [0], target: { id: 'b', email: 'b@example.com' } }))
      .resolves.toEqual({ speakerId: 'b', emailAdded: true })
    await client.assignSpeaker({ transcriptId: 7, segmentStarts: [0], target: { name: 'Dana', email: 'dana@example.com' } })
    expect(sent[0].body).toEqual({ segment_starts: [0], speaker_id: 'b', speaker_email: 'b@example.com' })
    expect(sent[1].body).toEqual({ segment_starts: [0], speaker_name: 'Dana', speaker_email: 'dana@example.com' })
  })

  test('Undo takes the email back', async () => {
    const { client, sent } = setup(() => new Response(null, { status: 204 }))
    await client.undoSpeakerAssignment({ transcriptId: 7, segmentStarts: [0], speakerId: 'a', addedEmail: 'b@example.com' })
    expect(sent[0].body).toEqual({ segment_starts: [0], speaker_id: 'a', added_email: 'b@example.com', edited_segment_starts: [] })
  })

  test('a refused email carries its code', async () => {
    const { client } = setup(() => json({ detail: 'x@y.z is used by Y.', code: 'email_taken' }, 409))
    await expect(client.updateSpeaker('a', { emails: ['x@y.z'] })).rejects.toMatchObject({ status: 409, code: 'email_taken' })
  })
})

describe('speaker handles', () => {
  test('a new speaker may come with a handle of its own', async () => {
    const { client, sent } = setup(() => json({ speaker_id: 'n' }))
    await client.assignSpeaker({ transcriptId: 7, segmentStarts: [0], target: { name: 'Dana', handle: 'dana.s' } })
    expect(sent[0].body).toEqual({ segment_starts: [0], speaker_name: 'Dana', speaker_handle: 'dana.s' })
  })

  test('a suggestion asks with the name and the speaker left out', async () => {
    const { client, sent } = setup(() => json({ handle: 'dana.scully2' }))
    expect(await client.getHandleSuggestion('Dana Scully', 'abc')).toBe('dana.scully2')
    await client.getHandleSuggestion('Dana Scully')
    expect(sent.map(r => r.url)).toEqual([
      'http://localhost:8000/speakers/handle-suggestion?name=Dana%20Scully&exclude=abc',
      'http://localhost:8000/speakers/handle-suggestion?name=Dana%20Scully',
    ])
  })

  test('the handle format: GET and PUT', async () => {
    const { client, sent } = setup(() => json({ format: 'f.last' }))
    expect(await client.getHandleFormat()).toBe('f.last')
    expect(await client.setHandleFormat('f.last')).toBe('f.last')
    expect(sent.map(({ url, method, body }) => [method, url, body])).toEqual([
      ['GET', 'http://localhost:8000/speakers/handle-format', undefined],
      ['PUT', 'http://localhost:8000/speakers/handle-format', { format: 'f.last' }],
    ])
  })

  test('the MCP server switch: GET and PUT', async () => {
    const { client, sent } = setup(() => json({ enabled: true }))
    expect(await client.getMcpEnabled()).toBe(true)
    expect(await client.setMcpEnabled(true)).toBe(true)
    expect(sent.map(({ url, method, body }) => [method, url, body])).toEqual([
      ['GET', 'http://localhost:8000/integrations/mcp', undefined],
      ['PUT', 'http://localhost:8000/integrations/mcp', { enabled: true }],
    ])
  })

  test('creates a speaker by name', async () => {
    const speaker = { id: 'n', name: 'Dana', handle: 'dana', handle_manual: false, color_index: 2, photo: null, emails: [], segments: 0, transcripts: 0, duration_sec: 0, last_seen: '' }
    const { client, sent } = setup(() => json(speaker, 201))
    expect(await client.createSpeaker({ name: 'Dana', handle: 'dana', color_index: 2 })).toMatchObject({ id: 'n', photo_url: null })
    expect(sent).toEqual([{ url: 'http://localhost:8000/speakers', method: 'POST', body: { name: 'Dana', handle: 'dana', color_index: 2 } }])
  })

  test('a refused handle carries its code', async () => {
    const { client } = setup(() => json({ detail: '@x is taken by Y.', code: 'handle_taken' }, 409))
    await expect(client.updateSpeaker('a', { handle: 'x' })).rejects.toMatchObject({ status: 409, code: 'handle_taken', message: '@x is taken by Y.' })
  })
})

describe('undoSpeakerAssignment', () => {
  test('sends the segments and who had them', async () => {
    const { client, sent } = setup(() => new Response(null, { status: 204 }))
    await client.undoSpeakerAssignment({ transcriptId: 7, segmentStarts: [0, 1.5], speakerId: 'a' })
    expect(sent).toEqual([{
      url: 'http://localhost:8000/transcripts/7/speaker-assignments/undo',
      method: 'POST',
      body: { segment_starts: [0, 1.5], speaker_id: 'a', edited_segment_starts: [] },
    }])
  })

  test('names the speaker the assignment created', async () => {
    const { client, sent } = setup(() => new Response(null, { status: 204 }))
    await client.undoSpeakerAssignment({ transcriptId: 7, segmentStarts: [0], speakerId: 'a', createdSpeakerId: 'n' })
    expect(sent[0].body).toEqual({ segment_starts: [0], speaker_id: 'a', created_speaker_id: 'n', edited_segment_starts: [] })
  })

  test('sends which segments had their speaker set by hand before', async () => {
    const { client, sent } = setup(() => new Response(null, { status: 204 }))
    await client.undoSpeakerAssignment({ transcriptId: 7, segmentStarts: [0, 1.5], speakerId: 'a', editedSegmentStarts: [1.5] })
    expect(sent[0].body).toEqual({ segment_starts: [0, 1.5], speaker_id: 'a', edited_segment_starts: [1.5] })
  })
})

describe('requests', () => {
  test('a new title: PATCH the transcript', async () => {
    const { client, sent } = setup()
    await client.updateTranscriptTitle(7, 'Weekly sync')
    expect(sent).toEqual([{ url: 'http://localhost:8000/transcripts/7', method: 'PATCH', body: { title: 'Weekly sync' } }])
  })

  test('an opened recording: POST its flag', async () => {
    const { client, sent } = setup()
    await client.markTranscriptOpened(7)
    expect(sent).toEqual([{ url: 'http://localhost:8000/transcripts/7/opened', method: 'POST' }])
  })

  test('several recordings: POST their ids to mark them or delete them', async () => {
    const { client, sent } = setup()
    await client.setTranscriptsOpened([7, 9], false)
    expect(sent).toEqual([{ url: 'http://localhost:8000/transcripts/opened', method: 'POST', body: { ids: [7, 9], opened: false } }])
    sent.length = 0
    await client.deleteTranscripts([7, 9])
    expect(sent).toEqual([{ url: 'http://localhost:8000/transcripts/delete', method: 'POST', body: { ids: [7, 9] } }])
  })

  test('the note: GET, PUT and DELETE, each from its version and as the editor', async () => {
    const doc = { type: 'doc', content: [] }
    const note = { content: doc, updated_at: 'x', version: 3, writer: { kind: 'editor', name: null } }
    const { client, sent } = setup(request => (
      request.method === 'GET' ? json(note)
        : request.method === 'PUT' ? json({ version: 4, updated_at: 'y' })
          : new Response(null, { status: 204 })))
    expect(await client.getNote(7)).toEqual(note)
    expect(await client.saveNote(7, doc, 3)).toEqual({ version: 4, updated_at: 'y' })
    await client.saveNote(7, doc, null)
    await client.deleteNote(7, 4)
    expect(sent.map(({ url, method, body }) => [method, url, body])).toEqual([
      ['GET', 'http://localhost:8000/transcripts/7/note', undefined],
      ['PUT', 'http://localhost:8000/transcripts/7/note', { content: doc, version: 3, writer: { kind: 'editor' } }],
      ['PUT', 'http://localhost:8000/transcripts/7/note', { content: doc, version: null, writer: { kind: 'editor' } }],
      ['DELETE', 'http://localhost:8000/transcripts/7/note?version=4&writer_kind=editor', undefined],
    ])
  })

  test('a note saved from a stale version is refused with its code', async () => {
    const { client } = setup(() => json({ detail: 'The note changed since this version: read it again', code: 'note_version_conflict', version: 5 }, 409))
    const refused = await client.saveNote(7, { type: 'doc', content: [] }, 3).catch((error: unknown) => error)
    expect(refused).toMatchObject({ status: 409, code: 'note_version_conflict' })
  })

  test('confirming a possible match and its undo', async () => {
    const { client, sent } = setup()
    await client.confirmPossibleMatch(7, 'a b')
    expect(sent).toEqual([{ url: 'http://localhost:8000/transcripts/7/possible-matches/a%20b/confirmed', method: 'POST' }])
    sent.length = 0
    await client.unconfirmPossibleMatch(7, 'a b')
    expect(sent).toEqual([{ url: 'http://localhost:8000/transcripts/7/possible-matches/a%20b/confirmed', method: 'DELETE' }])
  })

  test('segment text and removal', async () => {
    const { client, sent } = setup()
    await client.updateSegmentText(7, 2.5, 'Hello')
    await client.deleteSegment(7, 2.5)
    expect(sent[0]).toEqual({ url: 'http://localhost:8000/transcripts/7/segments/2.5/text', method: 'PATCH', body: { text: 'Hello' } })
    expect(sent[1]).toMatchObject({ url: 'http://localhost:8000/transcripts/7/segments/2.5', method: 'DELETE' })
  })

  test('a voice sample, with and without a transcript', async () => {
    const { client, sent } = setup(() => json({ transcript_id: 7, audio_path: 'a.wav', start: 0, end: 1, text: 'x' }))
    await client.getSpeakerSample('s')
    await client.getSpeakerSample('s', 7)
    expect(sent.map(s => s.url)).toEqual([
      'http://localhost:8000/speakers/s/sample',
      'http://localhost:8000/speakers/s/sample?transcript_id=7',
    ])
  })

  test('returns the body', async () => {
    const rows = [{ id: 1, title: 'a' }]
    const { client } = setup(() => json(rows))
    await expect(client.listTranscripts()).resolves.toEqual(rows)
  })
})

describe('getAudioUrl', () => {
  const recording = (audio_path: string) => ({ id: 7, audio_path }) as Transcript

  test('the audio route of the recording', () => {
    expect(setup().client.getAudioUrl(recording('/home/u/Запись #1.wav'))).toBe('http://localhost:8000/transcripts/7/audio')
  })

  test('a recording with no audio has nothing to play', () => {
    expect(setup().client.getAudioUrl(recording(''))).toBeNull()
  })
})

describe('getSpeakerCandidates', () => {
  test('asks the candidates route and gives its answer as it is', async () => {
    const entry = {
      candidates: [{ speaker_id: 'm', name: 'Mark', score: 0.82, suggested: true }],
      clip: { start: 16, end: 20, text: 'That was me.' },
    }
    const { client, sent } = setup(() => json({ u1: entry }))
    await expect(client.getSpeakerCandidates(7)).resolves.toEqual({ u1: entry })
    expect(sent[0].url).toBe('http://localhost:8000/transcripts/7/speaker-candidates')
  })

  test('no suggestions', async () => {
    const { client } = setup(() => json({}))
    await expect(client.getSpeakerCandidates(7)).resolves.toEqual({})
  })
})

describe('errors', () => {
  const failure = async (promise: Promise<unknown>) => promise.then(() => { throw new Error('did not fail') }, e => e as ApiError)

  test('carries the detail and the status', async () => {
    const { client } = setup(() => json({ detail: 'Transcript not found' }, 404))
    const error = await failure(client.getTranscript(7))
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ status: 404, message: 'Transcript not found' })
  })

  test('takes the first message of a rejected request', async () => {
    const { client } = setup(() => json({ detail: [{ loc: ['body', 'title'], msg: 'Too short', type: 'x' }] }, 422))
    expect(await failure(client.updateTranscriptTitle(7, ''))).toMatchObject({ status: 422, message: 'Too short' })
  })

  test('falls back to the status', async () => {
    const { client } = setup(() => new Response('oops', { status: 500 }))
    expect(await failure(client.listSpeakers())).toMatchObject({ status: 500, message: 'Server error 500' })
  })

  test('a backend that does not answer', async () => {
    const fetch = vi.fn(async () => { throw new TypeError('Failed to fetch') })
    const client = createBackendClient({ fetch: fetch as typeof globalThis.fetch })
    expect(await failure(client.listTranscripts())).toMatchObject({ status: 0, message: 'Failed to fetch' })
  })

  test('now is the current time', () => {
    const before = Date.now()
    const now = createBackendClient().now().getTime()
    expect(now).toBeGreaterThanOrEqual(before)
    expect(now).toBeLessThanOrEqual(Date.now())
  })
})


describe('getWaveform', () => {
  test('asks for the bars of a stretch and answers their levels', async () => {
    const { client, sent } = setup(() => json({ levels: [0, 0.5, 1] }))
    await expect(client.getWaveform(7, { bars: 3, start: 0, end: 12.5 })).resolves.toEqual([0, 0.5, 1])
    expect(sent[0].url).toBe('http://localhost:8000/transcripts/7/waveform?bars=3&start=0&end=12.5')
    expect(sent[0].method).toBe('GET')
  })
})

describe('listModels', () => {
  test('asks GET /models and answers the catalog as it is', async () => {
    const models = [
      { id: 'small', kind: 'whisper', bundled: false, name: 'Whisper Small', size: '244 MB', speed: '', installed: true },
      { id: 'ru', kind: 'alignment', installed: false, size: '~1.3 GB' },
    ]
    const { client, sent } = setup(() => json(models))
    await expect(client.listModels()).resolves.toEqual(models)
    expect(sent).toEqual([{ url: 'http://localhost:8000/models', method: 'GET', body: undefined }])
  })
})

describe('model downloads', () => {
  test('a download starts with no body and answers its job', async () => {
    const { client, sent } = setup(() => json({ job_id: 'j1' }))
    await expect(client.startModelDownload('cs')).resolves.toBe('j1')
    expect(sent).toEqual([{ url: 'http://localhost:8000/models/cs/download', method: 'POST', body: undefined }])
  })

  test('a cancel asks to stop that job', async () => {
    const { client, sent } = setup(() => json({ cancelled: 'j1' }))
    await client.cancelModelDownload('cs', 'j1')
    expect(sent).toEqual([{ url: 'http://localhost:8000/models/cs/download/j1', method: 'DELETE', body: undefined }])
  })

  test('progress comes from WS /ws/models of the job', () => {
    const urls: string[] = []
    class Socket { constructor(url: string) { urls.push(url) } close() {} }
    const client = createBackendClient({ WebSocketImpl: Socket as unknown as typeof WebSocket })
    client.watchModelDownload('j1', () => {})()
    expect(urls).toEqual(['ws://localhost:8000/ws/models/j1'])
  })
})

describe('updateQueueJob', () => {
  test('sends only the fields given', async () => {
    const { client, sent } = setup(() => json({ id: 'j', title: 'Standup' }))
    await expect(client.updateQueueJob('j', { title: 'Standup', language: null })).resolves.toMatchObject({ title: 'Standup' })
    expect(sent).toEqual([{ url: 'http://localhost:8000/queue/jobs/j', method: 'PATCH', body: { title: 'Standup', language: null } }])
  })
})

describe('queue controls', () => {
  test('start, pause and a new order answer the queue', async () => {
    const snapshot = { type: 'snapshot', paused: false, jobs: [] }
    const { client, sent } = setup(() => json(snapshot))
    await expect(client.startQueue()).resolves.toMatchObject({ paused: false })
    await client.pauseQueue()
    await client.reorderQueue(['b', 'a'])
    expect(sent).toEqual([
      { url: 'http://localhost:8000/queue/start', method: 'POST', body: undefined },
      { url: 'http://localhost:8000/queue/pause', method: 'POST', body: undefined },
      { url: 'http://localhost:8000/queue/order', method: 'PUT', body: { job_ids: ['b', 'a'] } },
    ])
  })

  test('deletes a job; a missing one is the backend\'s 404', async () => {
    const { client, sent } = setup(() => json({ deleted: true }))
    await expect(client.deleteQueueJob('j')).resolves.toBeUndefined()
    expect(sent).toEqual([{ url: 'http://localhost:8000/queue/jobs/j', method: 'DELETE', body: undefined }])
    const missing = setup(() => json({ detail: 'Job not found' }, 404))
    await expect(missing.client.deleteQueueJob('x')).rejects.toMatchObject({ status: 404, message: 'Job not found' })
  })

  test('deletes several jobs in one request and answers how many went', async () => {
    const { client, sent } = setup(() => json({ deleted: 2 }))
    await expect(client.deleteQueueJobs(['a', 'b', 'gone'])).resolves.toBe(2)
    expect(sent).toEqual([{ url: 'http://localhost:8000/queue/jobs/delete', method: 'POST', body: { ids: ['a', 'b', 'gone'] } }])
  })
})

describe('retryQueueJob', () => {
  test('asks to retry the job and answers it waiting', async () => {
    const { client, sent } = setup(() => json({ id: 'j', status: 'waiting' }))
    await expect(client.retryQueueJob('j')).resolves.toMatchObject({ status: 'waiting' })
    expect(sent).toEqual([{ url: 'http://localhost:8000/queue/jobs/j/retry', method: 'POST', body: undefined }])
  })
})

describe('addQueueJob', () => {
  test('sends the file, the model and the language, and answers the job', async () => {
    const job = { id: 'j', audio_path: '/in/a.mp3', title: 'a', whisper_model: 'small', language: 'ru', status: 'waiting' }
    const { client, sent } = setup(() => json(job))
    await expect(client.addQueueJob({ audioPath: '/in/a.mp3', whisperModel: 'small', language: 'ru' })).resolves.toEqual(job)
    expect(sent).toEqual([{ url: 'http://localhost:8000/queue/jobs', method: 'POST', body: { audio_path: '/in/a.mp3', whisper_model: 'small', language: 'ru', diarize: true } }])
  })

  test('leaves model and language to the backend as null, and no title: it takes the file name', async () => {
    const { client, sent } = setup(() => json({}))
    await client.addQueueJob({ audioPath: '/in/a.mp3', whisperModel: null, language: null })
    expect(sent[0].body).toEqual({ audio_path: '/in/a.mp3', whisper_model: null, language: null, diarize: true })
  })

  test('a title goes along when there is one', async () => {
    const { client, sent } = setup(() => json({}))
    await client.addQueueJob({ audioPath: '/in/a.mp3', whisperModel: null, language: null, title: 'Standup' })
    expect(sent[0].body).toEqual({ audio_path: '/in/a.mp3', whisper_model: null, language: null, diarize: true, title: 'Standup' })
  })

  test('a refusal carries its code next to the message', async () => {
    const { client } = setup(() => json({ detail: '"a.mp3" could not be read.', code: 'audio_not_readable' }, 400))
    await expect(client.addQueueJob({ audioPath: '/in/a.mp3', whisperModel: null, language: null }))
      .rejects.toMatchObject({ status: 400, message: '"a.mp3" could not be read.', code: 'audio_not_readable' })
  })

  test('an error without a code has none', async () => {
    const { client } = setup(() => json({ detail: 'Job not found' }, 404))
    await expect(client.retryQueueJob('x')).rejects.toMatchObject({ status: 404, code: null })
  })

  test('a missing model is the 400 with its detail', async () => {
    const { client } = setup(() => json({ detail: 'Diarization model is not installed. Download it in Settings.' }, 400))
    await expect(client.addQueueJob({ audioPath: '/in/a.mp3', whisperModel: null, language: null }))
      .rejects.toMatchObject({ status: 400, message: 'Diarization model is not installed. Download it in Settings.' })
  })
})

describe('live recording', () => {
  test('lists the system audio sources', async () => {
    const { client, sent } = setup(() => json({ sources: [{ id: '@DEFAULT_MONITOR@', label: 'System audio (default)' }] }))
    await expect(client.listCaptureSources()).resolves.toEqual([{ id: '@DEFAULT_MONITOR@', label: 'System audio (default)' }])
    expect(sent).toEqual([{ url: 'http://localhost:8000/audio/capture/sources', method: 'GET', body: undefined }])
  })

  test('lists the microphones', async () => {
    const { client, sent } = setup(() => json({ inputs: [{ id: 'alsa_input.maono', label: 'Maono' }] }))
    await expect(client.listMicInputs()).resolves.toEqual([{ id: 'alsa_input.maono', label: 'Maono' }])
    expect(sent).toEqual([{ url: 'http://localhost:8000/audio/capture/inputs', method: 'GET', body: undefined }])
  })

  test('starts a recording with its sources and job settings, and stops it', async () => {
    const live = { phase: 'live', title: 'Standup', started_at: 1763170000.25, mic: { on: true, device: null, available: true }, system: { on: true, device: null, available: true } }
    const { client, sent } = setup(() => json(live))
    const start = { mic: true, mic_device: null, system: true, system_source: 'bt.monitor', title: 'Standup', whisper_model: 'small', language: null }
    await expect(client.startRecording(start)).resolves.toEqual(live)
    await client.stopRecording()
    expect(sent).toEqual([
      { url: 'http://localhost:8000/audio/recording/start', method: 'POST', body: { ...start, diarize: true } },
      { url: 'http://localhost:8000/audio/recording/stop', method: 'POST', body: undefined },
    ])
  })

  test('a recording that cannot start is refused with the reason', async () => {
    const { client } = setup(() => json({ detail: 'parec is not installed' }, 400))
    await expect(client.startRecording({ mic: true, system: false, title: 'x' })).rejects.toEqual(new ApiError(400, 'parec is not installed'))
  })
})
