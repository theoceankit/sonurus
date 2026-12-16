import { describe, expect, test } from 'vitest'
import { QUEUE_JOB, queueSnapshot } from '../../api/fixtures/data'
import type { QueueJob } from '../../api/types'
import { canEditJob } from './job-settings'
import { applyOrder, deleteJobPrompt, deleteJobsPrompt, dropPlace, jobAdvice, jobStatusText, jobTitle, moveJob, pausedJobId, queueBadge, queueStateLabel, queueToggle, reorderJobIds } from './queue'

const job = (changes: Partial<QueueJob> = {}): QueueJob => ({
  ...QUEUE_JOB, id: 'j1', audio_path: '/data/recordings/sonorus-import-1.wav', title: 'Weekly sync', ...changes,
})

describe('header', () => {
  test('queueStateLabel: running, paused, paused by a recording', () => {
    expect(queueStateLabel(queueSnapshot())).toBe('Running')
    expect(queueStateLabel(queueSnapshot({ paused: true }))).toBe('Paused')
    expect(queueStateLabel(queueSnapshot({ paused: true, paused_by_recording: true, recording: { phase: 'live', title: 'Live', started_at: 0, job_id: 'rec-job', live: null, mic: { on: true, device: null, available: true }, system: { on: false, device: null, available: true } } }))).toBe('Paused while recording')
  })

  test('queueToggle: Pause queue while running, Resume queue while paused (also during a recording)', () => {
    expect(queueToggle(queueSnapshot())).toEqual({ action: 'pause', label: 'Pause queue', icon: 'pause' })
    expect(queueToggle(queueSnapshot({ paused: true }))).toEqual({ action: 'start', label: 'Resume queue', icon: 'play' })
    expect(queueToggle(queueSnapshot({ paused: true, paused_by_recording: true, recording: { phase: 'live', title: 'Live', started_at: 0, job_id: 'rec-job', live: null, mic: { on: true, device: null, available: true }, system: { on: false, device: null, available: true } } })).action).toBe('start')
  })
})

describe('in the title bar', () => {
  const LIVE = { phase: 'live' as const, title: 'Live', started_at: 0, job_id: 'rec-job', live: null, mic: { on: true, device: null, available: true }, system: { on: false, device: null, available: true } }
  const jobs = [
    job({ id: 'a', title: 'Weekly sync', status: 'running' }),
    job({ id: 'b', title: 'Design review' }),
    job({ id: 'c', title: 'Old call', status: 'failed' }),
  ]

  test('queueBadge: nothing with no jobs or while a recording holds the queue', () => {
    expect(queueBadge(undefined)).toBeNull()
    expect(queueBadge(queueSnapshot({ jobs: [] }))).toBeNull()
    expect(queueBadge(queueSnapshot({ jobs, paused: true, paused_by_recording: true, recording: LIVE }))).toBeNull()
    // Saved and queued, the recording gone, the queue not let go yet.
    expect(queueBadge(queueSnapshot({ jobs, paused: true, paused_by_recording: true }))).toBeNull()
  })

  test('queueBadge: running, with every job counted and the running one named', () => {
    expect(queueBadge(queueSnapshot({ jobs, running_job_id: 'a' }))).toEqual({
      state: 'running', count: 3, failed: 1, hint: 'Transcribing "Weekly sync", 1 waiting, 1 failed',
    })
  })

  test('queueBadge: a job over a finished recording goes by the recording\'s title', () => {
    const again = job({ id: 'a', kind: 'transcribe_again', transcript_id: 7, title: 'Old title', status: 'running' })
    expect(queueBadge(queueSnapshot({ jobs: [again] }), [{ id: 7, title: 'Renamed' }])?.hint).toBe('Transcribing "Renamed"')
  })

  test('queueBadge: paused, also when started by hand', () => {
    const waiting = jobs.map(j => (j.status === 'running' ? { ...j, status: 'waiting' as const } : j))
    expect(queueBadge(queueSnapshot({ jobs: waiting, paused: true }))).toEqual({
      state: 'paused', count: 3, failed: 1, hint: 'Transcription paused, 2 waiting, 1 failed',
    })
  })

  test('queueBadge: only failed jobs left', () => {
    const failed = [job({ id: 'x', status: 'failed' }), job({ id: 'y', status: 'failed' })]
    expect(queueBadge(queueSnapshot({ jobs: failed }))).toEqual({ state: 'failed', count: 2, failed: 2, hint: '2 failed' })
    // Paused or not, nothing is left to run.
    expect(queueBadge(queueSnapshot({ jobs: failed, paused: true }))?.state).toBe('failed')
  })
})

describe('job card', () => {
  test('the running job shows its step', () => {
    const running = job({ status: 'running' })
    expect(jobStatusText(running, queueSnapshot({ running_job_id: 'j1', step: 'Transcribing audio…' }))).toBe('Transcribing audio…')
    expect(jobStatusText(running, queueSnapshot({ running_job_id: 'j1' }))).toBe('Starting…')
  })

  test('waiting jobs: no place in the queue, and no separator dot', () => {
    expect(jobStatusText(job(), queueSnapshot({ jobs: [job()] }))).toBe('Waiting in the queue')
    expect(jobStatusText(job(), queueSnapshot({ paused: true, jobs: [job()] }))).toBe('Waiting, transcription paused')
  })

  test('a failed job: the missing model, or else that it failed; the error itself is shown apart', () => {
    expect(jobStatusText(job({ status: 'failed', error: 'Failed to load audio: ffmpeg version n9\n  built with gcc' }), queueSnapshot())).toBe('Transcription failed')
  })

  test('a missing model is named; an alignment model by the name of its language', () => {
    const failed = (changes: Partial<QueueJob>) => jobStatusText(job({ status: 'failed', error: 'long text', ...changes }), queueSnapshot())
    expect(failed({ error_code: 'alignment_model_missing', error_language: 'pt' })).toBe('Alignment model for "Portuguese" is not installed')
    expect(failed({ error_code: 'alignment_model_missing', error_language: 'xx' })).toBe('Alignment model for "xx" is not installed')
    expect(failed({ error_code: 'whisper_model_missing', error: 'Whisper model "tiny" is not installed. Download it in Settings.' }))
      .toBe('Whisper model "tiny" is not installed')
    expect(failed({ error_code: 'whisper_model_missing' })).toBe('Whisper model is not installed')
    expect(failed({ error_code: 'diarization_model_missing' })).toBe('Diarization model is missing, reinstall Sonorus')
  })

  test('a language without an alignment model is named; there is nothing to download', () => {
    const failed = (changes: Partial<QueueJob>) => jobStatusText(job({ status: 'failed', error: 'long text', ...changes }), queueSnapshot())
    expect(failed({ error_code: 'language_not_supported', error_language: 'bg' })).toBe('No alignment model for "Bulgarian"')
    expect(failed({ error_code: 'language_not_supported', error_language: 'xx' })).toBe('No alignment model for "xx"')
  })

  test('a model outside the catalog, memory and an unreadable file say what happened', () => {
    const failed = (changes: Partial<QueueJob>) => jobStatusText(job({ status: 'failed', error: 'long text', ...changes }), queueSnapshot())
    expect(failed({ error_code: 'whisper_model_unknown', error: 'Whisper model "large-v0" is not available. Choose another model in Transcription settings.' }))
      .toBe('Whisper model "large-v0" is not available')
    expect(failed({ error_code: 'whisper_model_unknown' })).toBe('Whisper model is not available')
    expect(failed({ error_code: 'out_of_memory' })).toBe('Not enough video memory')
    expect(failed({ error_code: 'out_of_ram' })).toBe('Not enough memory')
    expect(failed({ error_code: 'audio_unreadable' })).toBe('The file could not be read')
  })

  test('jobAdvice: what to do about a failure, for the codes that have a way out to tell', () => {
    const advice = (error_code: string | null, status: QueueJob['status'] = 'failed') => jobAdvice(job({ status, error_code }))
    expect(advice('whisper_model_unknown')).toBe('Choose another model in Transcription settings.')
    expect(advice('out_of_memory')).toBe('Close apps that use the graphics card, such as games, then retry. Or turn off the GPU in Settings.')
    expect(advice('out_of_ram')).toBe('Close other apps, then retry.')
    expect(advice('audio_unreadable')).toBe('It may be damaged or not an audio file. Remove it from the queue and import the file again.')
    expect(advice(null)).toBeNull()
    expect(advice('whisper_model_missing')).toBeNull()
    expect(advice('out_of_memory', 'waiting')).toBeNull()  // a retried job waits again: its code is gone in the backend too
  })

  test('jobAdvice: a job over a finished recording is not imported again', () => {
    const over = job({ status: 'failed', error_code: 'audio_unreadable', kind: 'transcribe_again', transcript_id: 7 })
    expect(jobAdvice(over)).toBe('It may be damaged or not an audio file. Remove it from the queue: the recording stays as it is.')
  })

  test('deleteJobPrompt: an import keeps the original file', () => {
    const prompt = deleteJobPrompt(job())
    expect(prompt.title).toBe('Remove "Weekly sync" from the queue?')
    expect(prompt.body).toMatch(/original file is kept/)
  })

  test('deleteJobPrompt: a live recording is gone for good', () => {
    const prompt = deleteJobPrompt(job({ audio_path: '/data/recordings/sonorus-rec-1.webm', title: 'Call' }))
    expect(prompt.title).toBe('Remove "Call" from the queue?')
    expect(prompt.body).toMatch(/recording will be deleted/)
    expect(prompt.body).toMatch(/cannot be undone/)
  })

  test('deleteJobsPrompt: one question for several, a sentence for each kind among them, no titles', () => {
    const live = job({ id: 'l', audio_path: '/data/recordings/sonorus-rec-1.webm', title: 'Call' })
    const imported = job({ id: 'i', title: 'Import' })
    const again = job({ id: 'g', kind: 'transcribe_again', transcript_id: 7, title: 'Again' })
    const all = deleteJobsPrompt([live, imported, again], 'i')
    expect(all.title).toBe('Remove 3 jobs from the queue?')
    expect(all.body).toEqual([
      'The transcription in progress stops.',
      'New recordings among them will be deleted. This cannot be undone.',
      "For imported files, the app's copy is deleted. Your original files are kept.",
      'Recordings already transcribed stay as they are.',
    ].join(' '))
    expect(all.body).not.toMatch(/Call|Import|Again/)
    const imports = deleteJobsPrompt([imported, job({ id: 'i2' })], null)
    expect(imports).toEqual({ title: 'Remove 2 jobs from the queue?', body: "For imported files, the app's copy is deleted. Your original files are kept." })
  })

  test('deleteJobsPrompt: one job asks as before', () => {
    expect(deleteJobsPrompt([job()], 'j1', 'Shown title')).toEqual(deleteJobPrompt(job(), 'Shown title'))
  })
})

describe('a job over a finished recording', () => {
  const again = job({ kind: 'transcribe_again', transcript_id: 7, audio_path: '/data/recordings/sonorus-import-7.wav', title: 'Old title' })
  const identify = job({ kind: 'identify_speakers', transcript_id: 7, whisper_model: '', title: 'Old title' })

  test('says what it does while it waits and when it fails', () => {
    expect(jobStatusText(again, queueSnapshot({ jobs: [again] }))).toBe('Waiting to be transcribed again')
    expect(jobStatusText(identify, queueSnapshot({ paused: true, jobs: [identify] }))).toBe('Waiting to identify speakers, transcription paused')
    expect(jobStatusText({ ...identify, status: 'failed', error: 'boom' }, queueSnapshot())).toBe('Identifying speakers failed')
  })

  test('follows the title of the recording', () => {
    expect(jobTitle(again, [{ id: 7, title: 'Renamed' }])).toBe('Renamed')
    expect(jobTitle(again, undefined)).toBe('Old title')
    expect(jobTitle(job(), [{ id: 7, title: 'Renamed' }])).toBe('Weekly sync')
  })

  test('deleting it leaves the recording', () => {
    const prompt = deleteJobPrompt(again, 'Renamed')
    expect(prompt.title).toBe('Remove "Renamed" from the queue?')
    expect(prompt.body).toMatch(/recording stays as it is/)
    expect(prompt.body).not.toMatch(/deleted/)
  })

  test('identifying speakers has no settings to change', () => {
    expect(canEditJob(again)).toBe(true)
    expect(canEditJob(identify)).toBe(false)
  })
})

describe('order', () => {
  test('reorderJobIds: before / after the target', () => {
    const ids = ['a', 'b', 'c', 'd']
    expect(reorderJobIds(ids, 'd', 'b', 'before')).toEqual(['a', 'd', 'b', 'c'])
    expect(reorderJobIds(ids, 'a', 'c', 'after')).toEqual(['b', 'c', 'a', 'd'])
    expect(reorderJobIds(ids, 'a', 'd', 'after')).toEqual(['b', 'c', 'd', 'a'])
    expect(reorderJobIds(ids, 'c', 'a', 'before')).toEqual(['c', 'a', 'b', 'd'])
  })

  test('reorderJobIds: onto itself or an unknown id, the same order', () => {
    const ids = ['a', 'b', 'c']
    expect(reorderJobIds(ids, 'b', 'b', 'after')).toEqual(ids)
    expect(reorderJobIds(ids, 'x', 'b', 'after')).toEqual(ids)
    expect(reorderJobIds(ids, 'a', 'x', 'after')).toEqual(ids)
  })

  test('reorderJobIds: does not change the input', () => {
    const ids = ['a', 'b']
    reorderJobIds(ids, 'a', 'b', 'after')
    expect(ids).toEqual(['a', 'b'])
  })

  test('dropPlace: upper half before, lower half after', () => {
    expect(dropPlace({ top: 100, height: 40 }, 110)).toBe('before')
    expect(dropPlace({ top: 100, height: 40 }, 119)).toBe('before')
    expect(dropPlace({ top: 100, height: 40 }, 120)).toBe('after')
    expect(dropPlace({ top: 100, height: 40 }, 139)).toBe('after')
  })

  test('moveJob: a step up or down, not past the ends', () => {
    const ids = ['a', 'b', 'c']
    expect(moveJob(ids, 'b', -1)).toEqual(['b', 'a', 'c'])
    expect(moveJob(ids, 'b', 1)).toEqual(['a', 'c', 'b'])
    expect(moveJob(ids, 'a', -1)).toBeNull()
    expect(moveJob(ids, 'c', 1)).toBeNull()
    expect(moveJob(ids, 'x', 1)).toBeNull()
    expect(ids).toEqual(['a', 'b', 'c'])
  })

  test('moveJob among some jobs passes over the others', () => {
    const ids = ['a', 'x', 'b', 'y', 'c']
    const among = ['a', 'b', 'c']
    expect(moveJob(ids, 'b', -1, among)).toEqual(['b', 'a', 'x', 'y', 'c'])
    expect(moveJob(ids, 'b', 1, among)).toEqual(['a', 'x', 'y', 'c', 'b'])
    expect(moveJob(ids, 'a', -1, among)).toBeNull()
    expect(moveJob(ids, 'x', 1, among)).toBeNull()
  })
})

describe('applyOrder', () => {
  const jobs = ['a', 'b', 'c'].map(id => job({ id }))
  const ids = (list: readonly QueueJob[]) => list.map(j => j.id)

  test('shows the jobs in the given order, with the snapshot\'s data', () => {
    const fresh = jobs.map(j => (j.id === 'b' ? { ...j, status: 'running' as const } : j))
    const shown = applyOrder(fresh, ['c', 'a', 'b'])
    expect(ids(shown)).toEqual(['c', 'a', 'b'])
    expect(shown[2].status).toBe('running')
  })

  test('a job gone since drops out; a new one comes last, in the snapshot\'s order', () => {
    const now = [...jobs.filter(j => j.id !== 'a'), job({ id: 'd' }), job({ id: 'e' })]
    expect(ids(applyOrder(now, ['c', 'a', 'b']))).toEqual(['c', 'b', 'd', 'e'])
  })

  test('without an order the jobs stay as they are', () => {
    expect(applyOrder(jobs, null)).toBe(jobs)
  })
})

describe('the paused dot', () => {
  test('none while the queue runs', () => {
    expect(pausedJobId(queueSnapshot({ jobs: [job({ id: 'a' })] }))).toBeNull()
  })

  test('on the first job of the queue that has not failed', () => {
    const jobs = [job({ id: 'a', status: 'failed' }), job({ id: 'b' }), job({ id: 'c' })]
    expect(pausedJobId(queueSnapshot({ paused: true, jobs }))).toBe('b')
  })

  test('none when every job failed', () => {
    expect(pausedJobId(queueSnapshot({ paused: true, jobs: [job({ id: 'a', status: 'failed' })] }))).toBeNull()
  })
})
