import { afterEach, describe, expect, test, vi } from 'vitest'
import { ApiError } from '../client'
import { effectiveSpeaker, UNASSIGNED, type QueueUpdate, type Segment } from '../types'
import { BOARDS } from './boards'
import { DESIGN_REVIEW_ID, GONE_AUDIO_IDS, QUEUE_JOB, queueSnapshot, SPEAKER_IDS, WEEKLY_SYNC_ID } from './data'
import { EVENT_SCRIPTS } from './event-scripts'
import type { ApiClient } from '../client'
import { BROKEN_MIC, BROKEN_SOURCE, createFixtureClient, NO_MODELS } from './fixture-client'
import { DEFAULT_INSTALLED } from './models'
import { ALIGNMENT_MODELS } from '../../transcribe/languages'

const START = { mic: true, mic_device: null, system: true, system_source: null, title: 'Recording', whisper_model: 'large-v3', language: null }
const LIVE = { phase: 'live' as const, title: 'Standup', started_at: 1763170000, job_id: 'rec-job', live: null, mic: { on: true, device: null, available: true }, system: { on: false, device: null, available: true } }

const { anna, lena, mark, oliver, sofia, unknown1 } = SPEAKER_IDS
const talkTime = (segments: Segment[], id: string) =>
  segments.filter(s => effectiveSpeaker(s) === id).reduce((sum, s) => sum + s.end - s.start, 0)

afterEach(() => vi.useRealTimers())

const startsOf = async (client: ApiClient, id: string) =>
  (await client.getTranscript(WEEKLY_SYNC_ID)).segments.filter(s => effectiveSpeaker(s) === id).map(s => s.start)

describe('board data', () => {
  test('today is the day of the boards, whatever the clock says', () => {
    const now = createFixtureClient().now()
    expect([now.getFullYear(), now.getMonth(), now.getDate()]).toEqual([2026, 9, 5])
  })

  test('has the recordings and the speakers of the boards', async () => {
    const client = createFixtureClient()
    const transcripts = await client.listTranscripts()
    const speakers = await client.listSpeakers()
    expect(transcripts).toHaveLength(16)
    expect(new Set(transcripts.map(t => t.id)).size).toBe(16)
    expect(speakers.filter(s => s.name)).toHaveLength(13)
    expect(speakers.some(s => s.name === null)).toBe(true)
  })

  test('the talk times add up as on the review board', async () => {
    const { segments } = await createFixtureClient().getTranscript(WEEKLY_SYNC_ID)
    expect(talkTime(segments, anna)).toBe(19)
    expect(talkTime(segments, mark)).toBe(11)
    expect(talkTime(segments, unknown1)).toBe(9)
    expect(talkTime(segments, oliver)).toBe(7)
    expect(Math.max(...segments.map(s => s.end))).toBe(53)
  })

  test('every speaker in the data is known', () => {
    const known = new Set(BOARDS.review.speakers.map(s => s.id))
    for (const t of BOARDS.review.transcripts) for (const id of t.speakers) expect(known).toContain(id)
    for (const s of BOARDS.review.details[0].segments) expect(known).toContain(s.speaker_resolved)
  })

  test('speaker ids are UUID4', () => {
    for (const s of BOARDS.review.speakers) expect(s.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  })

  test('review: one speaker with no name, as the app has it', async () => {
    const candidates = await createFixtureClient().getSpeakerCandidates(WEEKLY_SYNC_ID)
    expect(Object.keys(candidates)).toEqual([unknown1])
    expect(candidates[unknown1].possible_match).toBe(false)
  })

  test('possibleMatches: three recognized speakers to confirm as well', async () => {
    const candidates = await createFixtureClient({ board: 'possibleMatches' }).getSpeakerCandidates(WEEKLY_SYNC_ID)
    expect(Object.entries(candidates).filter(([, answer]) => answer.possible_match).map(([id]) => id).sort()).toEqual([lena, oliver, sofia].sort())
    // The speaker themselves comes first.
    expect(candidates[oliver].candidates[0]).toMatchObject({ speaker_id: oliver, suggested: true })
  })

  test('confirming a possible match takes it out of the review, and Undo brings it back', async () => {
    const client = createFixtureClient({ board: 'possibleMatches' })
    await client.confirmPossibleMatch(WEEKLY_SYNC_ID, oliver)
    expect(await client.getSpeakerCandidates(WEEKLY_SYNC_ID)).not.toHaveProperty(oliver)
    expect(talkTime((await client.getTranscript(WEEKLY_SYNC_ID)).segments, oliver)).toBeGreaterThan(0)
    await client.unconfirmPossibleMatch(WEEKLY_SYNC_ID, oliver)
    expect((await client.getSpeakerCandidates(WEEKLY_SYNC_ID))[oliver].possible_match).toBe(true)
  })

  test('only a possible match can be confirmed', async () => {
    const client = createFixtureClient({ board: 'possibleMatches' })
    await expect(client.confirmPossibleMatch(WEEKLY_SYNC_ID, unknown1)).rejects.toMatchObject({ status: 404 })
    await expect(client.unconfirmPossibleMatch(WEEKLY_SYNC_ID, mark)).rejects.toMatchObject({ status: 404 })
    await expect(client.confirmPossibleMatch(999, oliver)).rejects.toMatchObject({ status: 404 })
  })

  test('possibleMatches: four speakers with candidates sorted by score, as on the card', async () => {
    const candidates = await createFixtureClient({ board: 'possibleMatches' }).getSpeakerCandidates(WEEKLY_SYNC_ID)
    expect(Object.keys(candidates)).toHaveLength(4)
    expect(candidates[unknown1].candidates.map(c => c.score)).toEqual([0.82, 0.41, 0.12])
    expect(candidates[oliver].candidates.map(c => c.score)).toEqual([0.64, 0.31, 0.18])
    for (const { candidates: list } of Object.values(candidates)) {
      expect(list.length).toBeLessThanOrEqual(3)
      expect(list).toEqual([...list].sort((a, b) => b.score - a.score))
    }
  })

  test('possibleMatches: only the first candidate is suggested and every speaker has a clip', async () => {
    const candidates = await createFixtureClient({ board: 'possibleMatches' }).getSpeakerCandidates(WEEKLY_SYNC_ID)
    for (const { candidates: list, clip } of Object.values(candidates)) {
      expect(list.map(c => c.suggested)).toEqual([true, false, false])
      expect(clip?.end).toBeGreaterThan(clip?.start ?? Infinity)
    }
    expect(candidates[unknown1].clip).toMatchObject({ start: 16, end: 20 })
  })

  test('reviewDone: the unknown speaker is Mark and nothing is left to review', async () => {
    const client = createFixtureClient({ board: 'reviewDone' })
    const { segments } = await client.getTranscript(WEEKLY_SYNC_ID)
    expect(talkTime(segments, mark)).toBe(20)
    expect(await client.getSpeakerCandidates(WEEKLY_SYNC_ID)).toEqual({})
  })

  test('unassigned: the segment shows as unassigned', async () => {
    const { segments } = await createFixtureClient({ board: 'unassigned' }).getTranscript(WEEKLY_SYNC_ID)
    expect(effectiveSpeaker(segments.find(s => s.start === 16)!)).toBe(UNASSIGNED)
  })
})

describe('scenarios', () => {
  test('loading never answers', async () => {
    const client = createFixtureClient({ scenario: 'loading' })
    const settled = vi.fn()
    client.listTranscripts().then(settled, settled)
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(settled).not.toHaveBeenCalled()
  })

  test('empty has no rows and an idle queue', async () => {
    const client = createFixtureClient({ scenario: 'empty' })
    expect(await client.listTranscripts()).toEqual([])
    expect(await client.listSpeakers()).toEqual([])
    expect((await client.getQueue()).jobs).toEqual([])
    await expect(client.getTranscript(WEEKLY_SYNC_ID)).rejects.toMatchObject({ status: 404 })
  })

  test('error rejects reads and changes', async () => {
    const client = createFixtureClient({ scenario: 'error' })
    await expect(client.listTranscripts()).rejects.toBeInstanceOf(ApiError)
    await expect(client.updateTranscriptTitle(WEEKLY_SYNC_ID, 'x')).rejects.toMatchObject({ status: 500 })
  })

  test('an override changes one method', async () => {
    const client = createFixtureClient({
      overrides: { updateSegmentText: () => Promise.reject(new ApiError(409, 'Busy')) },
    })
    await expect(client.updateSegmentText(WEEKLY_SYNC_ID, 0, 'x')).rejects.toMatchObject({ status: 409 })
    expect(await client.listTranscripts()).toHaveLength(16)
  })
})

describe('changes', () => {
  test('a new title reaches the list too', async () => {
    const client = createFixtureClient()
    await client.updateTranscriptTitle(WEEKLY_SYNC_ID, 'New')
    expect((await client.getTranscript(WEEKLY_SYNC_ID)).title).toBe('New')
    expect((await client.listTranscripts()).find(t => t.id === WEEKLY_SYNC_ID)?.title).toBe('New')
  })

  test('marking a recording opened shows in the list', async () => {
    const client = createFixtureClient()
    expect((await client.listTranscripts()).find(t => t.id === DESIGN_REVIEW_ID)?.opened).toBe(false)
    await client.markTranscriptOpened(DESIGN_REVIEW_ID)
    expect((await client.listTranscripts()).find(t => t.id === DESIGN_REVIEW_ID)?.opened).toBe(true)
    await expect(client.markTranscriptOpened(999)).rejects.toMatchObject({ status: 404 })
  })

  test('segment text and removal', async () => {
    const client = createFixtureClient()
    await client.updateSegmentText(WEEKLY_SYNC_ID, 5, 'Edited')
    await client.deleteSegment(WEEKLY_SYNC_ID, 8)
    const { segments } = await client.getTranscript(WEEKLY_SYNC_ID)
    expect(segments.find(s => s.start === 5)?.text).toBe('Edited')
    expect(segments.some(s => s.start === 8)).toBe(false)
    await expect(client.deleteSegment(WEEKLY_SYNC_ID, 8)).rejects.toMatchObject({ status: 404 })
  })

  test('the note of a recording: stored, listed and deleted with it', async () => {
    const client = createFixtureClient()
    const hasNote = async (id: number) => (await client.listTranscripts()).find(t => t.id === id)?.has_note
    expect((await client.getNote(DESIGN_REVIEW_ID)).content).toBeNull()
    expect(await hasNote(DESIGN_REVIEW_ID)).toBe(false)
    const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hi' }] }] }
    await client.saveNote(DESIGN_REVIEW_ID, doc, null)
    expect((await client.getNote(DESIGN_REVIEW_ID)).content).toEqual(doc)
    expect(await hasNote(DESIGN_REVIEW_ID)).toBe(true)
    await client.deleteNote(DESIGN_REVIEW_ID, null)
    expect((await client.getNote(DESIGN_REVIEW_ID)).content).toBeNull()
    expect(await hasNote(DESIGN_REVIEW_ID)).toBe(false)
    await expect(client.getNote(999)).rejects.toMatchObject({ status: 404 })
    await expect(client.saveNote(999, doc, null)).rejects.toMatchObject({ status: 404 })
  })

  test('notes have versions, refuse a stale write and announce every change', async () => {
    const client = createFixtureClient()
    const events: unknown[] = []
    const stop = client.subscribeAppEvents(event => events.push(event))
    const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hi' }] }] }
    const { version } = await client.saveNote(DESIGN_REVIEW_ID, doc, null)
    const theirs = client.writeNoteElsewhere(DESIGN_REVIEW_ID, doc)
    await expect(client.saveNote(DESIGN_REVIEW_ID, doc, version)).rejects.toMatchObject({ status: 409, code: 'note_version_conflict' })
    expect(await client.getNote(DESIGN_REVIEW_ID)).toMatchObject({ version: theirs, writer: { kind: 'mcp', name: 'Claude Code' } })
    await client.deleteNote(DESIGN_REVIEW_ID, theirs)
    await vi.waitFor(() => expect(events).toContainEqual({ type: 'connected' }))
    expect(events.filter(e => (e as { type: string }).type === 'note_changed')).toEqual([
      { type: 'note_changed', transcript_id: DESIGN_REVIEW_ID, version, writer: { kind: 'editor', name: null } },
      { type: 'note_changed', transcript_id: DESIGN_REVIEW_ID, version: theirs, writer: { kind: 'mcp', name: 'Claude Code' } },
      { type: 'note_changed', transcript_id: DESIGN_REVIEW_ID, version: null, writer: { kind: 'editor', name: null } },
    ])
    stop()
  })

  test('the weekly sync comes with a note', async () => {
    const client = createFixtureClient()
    expect((await client.getNote(WEEKLY_SYNC_ID)).content).toMatchObject({ type: 'doc' })
    expect((await client.listTranscripts()).find(t => t.id === WEEKLY_SYNC_ID)?.has_note).toBe(true)
    await client.deleteTranscripts([WEEKLY_SYNC_ID])
    await expect(client.getNote(WEEKLY_SYNC_ID)).rejects.toMatchObject({ status: 404 })
  })

  test('deleting a recording', async () => {
    const client = createFixtureClient()
    await client.deleteTranscripts([WEEKLY_SYNC_ID])
    expect(await client.listTranscripts()).toHaveLength(15)
    await expect(client.getTranscript(WEEKLY_SYNC_ID)).rejects.toMatchObject({ status: 404 })
  })

  test('assigning all segments of a speaker clears the review of that speaker', async () => {
    const client = createFixtureClient()
    await client.assignSpeaker({ transcriptId: WEEKLY_SYNC_ID, segmentStarts: await startsOf(client, unknown1), target: { id: mark } })
    const { segments } = await client.getTranscript(WEEKLY_SYNC_ID)
    expect(talkTime(segments, mark)).toBe(20)
    expect(talkTime(segments, unknown1)).toBe(0)
    expect(await client.getSpeakerCandidates(WEEKLY_SYNC_ID)).not.toHaveProperty(unknown1)
    const item = (await client.listTranscripts()).find(t => t.id === WEEKLY_SYNC_ID)
    expect(item?.speakers).not.toContain(unknown1)
  })

  test('a correction reads back as the backend gives it: in speaker_resolved', async () => {
    const client = createFixtureClient()
    await client.assignSpeaker({ transcriptId: WEEKLY_SYNC_ID, segmentStarts: [5], target: { id: anna } })
    const { segments } = await client.getTranscript(WEEKLY_SYNC_ID)
    const corrected = segments.find(s => s.start === 5)
    expect(corrected).toMatchObject({ speaker_resolved: anna })
    expect(corrected).not.toHaveProperty('speaker_final')
  })

  test('assigning one segment leaves the others', async () => {
    const client = createFixtureClient()
    await client.assignSpeaker({ transcriptId: WEEKLY_SYNC_ID, segmentStarts: [5], target: { id: anna } })
    const { segments } = await client.getTranscript(WEEKLY_SYNC_ID)
    expect(effectiveSpeaker(segments.find(s => s.start === 5)!)).toBe(anna)
    expect(effectiveSpeaker(segments.find(s => s.start === 8)!)).toBe(mark)
  })

  test('assigning clears unassigned: the correction wins', async () => {
    const client = createFixtureClient({ board: 'unassigned' })
    await client.assignSpeaker({ transcriptId: WEEKLY_SYNC_ID, segmentStarts: [16], target: { id: mark } })
    const { segments } = await client.getTranscript(WEEKLY_SYNC_ID)
    expect(effectiveSpeaker(segments.find(s => s.start === 16)!)).toBe(mark)
  })

  test('assigning to a new speaker creates it', async () => {
    const client = createFixtureClient()
    await client.assignSpeaker({ transcriptId: WEEKLY_SYNC_ID, segmentStarts: await startsOf(client, unknown1), target: { name: 'Olivia Brown', colorIndex: 2 } })
    const created = (await client.listSpeakers()).find(s => s.name === 'Olivia Brown')
    expect(created?.color_index).toBe(2)
    const { segments } = await client.getTranscript(WEEKLY_SYNC_ID)
    expect(effectiveSpeaker(segments.find(s => s.start === 16)!)).toBe(created?.id)
  })

  test('assigning to a speaker that does not exist fails', async () => {
    const client = createFixtureClient()
    await expect(client.assignSpeaker({ transcriptId: WEEKLY_SYNC_ID, segmentStarts: [0], target: { id: 'nobody' } }))
      .rejects.toMatchObject({ status: 404 })
  })

  test('renaming a speaker', async () => {
    const client = createFixtureClient()
    const updated = await client.updateSpeaker(unknown1, { name: 'Tom', color_index: 3 })
    expect(updated).toMatchObject({ name: 'Tom', color_index: 3 })
  })

  test('a voice sample comes from the segments of the speaker', async () => {
    const client = createFixtureClient()
    expect(await client.getSpeakerSample(unknown1, WEEKLY_SYNC_ID)).toMatchObject({ transcript_id: WEEKLY_SYNC_ID, start: 16, end: 25 })
    // Priya is in no recording; Kate is only in the list, and gets one turn there.
    await expect(client.getSpeakerSample(SPEAKER_IDS.priya)).rejects.toMatchObject({ status: 404 })
    expect(await client.getSpeakerSample(SPEAKER_IDS.kate)).toMatchObject({ transcript_id: 5 })
  })

  test('clients do not share changes, and results are copies', async () => {
    const first = createFixtureClient()
    await first.updateTranscriptTitle(WEEKLY_SYNC_ID, 'Changed')
    const second = createFixtureClient()
    const transcript = await second.getTranscript(WEEKLY_SYNC_ID)
    expect(transcript.title).toBe('Weekly product sync')
    transcript.title = 'Local edit'
    expect((await second.getTranscript(WEEKLY_SYNC_ID)).title).toBe('Weekly product sync')
    expect(BOARDS.review.details[0].title).toBe('Weekly product sync')
  })
})

describe('queue events', () => {
  test('a subscriber first gets the snapshot, after the subscribe returns', async () => {
    vi.useFakeTimers()
    const events: QueueUpdate[] = []
    createFixtureClient().subscribeQueueEvents(e => events.push(e))
    expect(events).toEqual([])
    await vi.advanceTimersByTimeAsync(0)
    expect(events.map(e => e.type)).toEqual(['snapshot'])
  })

  test('no snapshot while the backend is not there', async () => {
    vi.useFakeTimers()
    const events: QueueUpdate[] = []
    createFixtureClient({ scenario: 'error' }).subscribeQueueEvents(e => events.push(e))
    await vi.advanceTimersByTimeAsync(10)
    expect(events).toEqual([])
  })

  test('the transcribing script ends with a new recording in the list', async () => {
    vi.useFakeTimers()
    const client = createFixtureClient()
    const events: QueueUpdate[] = []
    client.subscribeQueueEvents(e => events.push(e))
    await vi.advanceTimersByTimeAsync(0)
    events.length = 0

    client.playEvents(EVENT_SCRIPTS.transcribing)
    await vi.advanceTimersByTimeAsync(1000)
    expect(events.at(-1)).toMatchObject({ type: 'snapshot', step: 'Loading models…' })
    expect((await client.getQueue()).step).toBe('Loading models…')

    await vi.advanceTimersByTimeAsync(10000)
    expect(events.map(e => e.type)).toEqual(['snapshot', 'snapshot', 'snapshot', 'text_fragments', 'snapshot', 'job_done', 'snapshot'])
    expect((await client.getQueue()).jobs).toEqual([])
    const [newest] = await client.listTranscripts()
    expect(newest.title).toBe('Planning call')
    expect((await client.getTranscript(newest.id)).segments).toHaveLength(2)
  })

  test('the failed script leaves the job failed in the queue', async () => {
    vi.useFakeTimers()
    const client = createFixtureClient()
    const events: QueueUpdate[] = []
    client.subscribeQueueEvents(e => events.push(e))
    client.playEvents(EVENT_SCRIPTS.failed)
    await vi.advanceTimersByTimeAsync(10000)
    expect(events.find(e => e.type === 'job_failed')).toMatchObject({ error_code: 'alignment_model_missing', error_language: 'pt' })
    expect((await client.getQueue()).jobs[0].status).toBe('failed')
    expect(await client.listTranscripts()).toHaveLength(16)
  })

  test('stopping a script and unsubscribing end the events', async () => {
    vi.useFakeTimers()
    const client = createFixtureClient()
    const first: QueueUpdate[] = []
    const second: QueueUpdate[] = []
    const unsubscribe = client.subscribeQueueEvents(e => first.push(e))
    client.subscribeQueueEvents(e => second.push(e))
    await vi.advanceTimersByTimeAsync(0)
    unsubscribe()
    const stop = client.playEvents(EVENT_SCRIPTS.transcribing)
    await vi.advanceTimersByTimeAsync(0)
    expect(first).toHaveLength(1)
    expect(second).toHaveLength(2)
    stop()
    await vi.advanceTimersByTimeAsync(10000)
    expect(second).toHaveLength(2)
  })
})

describe('undoing an assignment', () => {
  test('a speaker the assignment created goes, unless it got other segments', async () => {
    const client = createFixtureClient()
    const first = await client.assignSpeaker({ transcriptId: WEEKLY_SYNC_ID, segmentStarts: [5], target: { name: 'Olivia Brown' } })
    await client.undoSpeakerAssignment({ transcriptId: WEEKLY_SYNC_ID, segmentStarts: [5], speakerId: mark, createdSpeakerId: first.speakerId })
    expect((await client.listSpeakers()).some(s => s.id === first.speakerId)).toBe(false)

    const second = await client.assignSpeaker({ transcriptId: WEEKLY_SYNC_ID, segmentStarts: [5], target: { name: 'Olivia Brown' } })
    await client.assignSpeaker({ transcriptId: WEEKLY_SYNC_ID, segmentStarts: [8], target: { id: second.speakerId } })
    await client.undoSpeakerAssignment({ transcriptId: WEEKLY_SYNC_ID, segmentStarts: [5], speakerId: mark, createdSpeakerId: second.speakerId })
    expect((await client.listSpeakers()).some(s => s.id === second.speakerId)).toBe(true)
  })

  test('a segment deleted since is skipped', async () => {
    const client = createFixtureClient()
    await client.assignSpeaker({ transcriptId: WEEKLY_SYNC_ID, segmentStarts: [5, 8], target: { id: anna } })
    await client.deleteSegment(WEEKLY_SYNC_ID, 5)
    await client.undoSpeakerAssignment({ transcriptId: WEEKLY_SYNC_ID, segmentStarts: [5, 8], speakerId: mark })
    const { segments } = await client.getTranscript(WEEKLY_SYNC_ID)
    expect(effectiveSpeaker(segments.find(s => s.start === 8)!)).toBe(mark)
  })

  const starts = (segments: Segment[], id: string) => segments.filter(s => effectiveSpeaker(s) === id).map(s => s.start)

  test('gives the segments back and leaves those the speaker had before', async () => {
    const client = createFixtureClient()
    const { segments } = await client.getTranscript(WEEKLY_SYNC_ID)
    const segmentStarts = starts(segments, unknown1)
    const marks = starts(segments, mark)
    await client.assignSpeaker({ transcriptId: WEEKLY_SYNC_ID, segmentStarts: await startsOf(client, unknown1), target: { id: mark } })
    await client.undoSpeakerAssignment({ transcriptId: WEEKLY_SYNC_ID, segmentStarts, speakerId: unknown1 })
    const after = (await client.getTranscript(WEEKLY_SYNC_ID)).segments
    expect(starts(after, unknown1)).toEqual(segmentStarts)
    expect(starts(after, mark)).toEqual(marks)
  })

  test('brings back the candidates and the clip', async () => {
    const client = createFixtureClient()
    const before = await client.getSpeakerCandidates(WEEKLY_SYNC_ID)
    const { segments } = await client.getTranscript(WEEKLY_SYNC_ID)
    await client.assignSpeaker({ transcriptId: WEEKLY_SYNC_ID, segmentStarts: await startsOf(client, unknown1), target: { id: mark } })
    expect((await client.getSpeakerCandidates(WEEKLY_SYNC_ID))[unknown1]).toBeUndefined()
    await client.undoSpeakerAssignment({ transcriptId: WEEKLY_SYNC_ID, segmentStarts: starts(segments, unknown1), speakerId: unknown1 })
    expect((await client.getSpeakerCandidates(WEEKLY_SYNC_ID))[unknown1]).toEqual(before[unknown1])
  })

  test('the list of the recording has the speaker again', async () => {
    const client = createFixtureClient()
    const { segments } = await client.getTranscript(WEEKLY_SYNC_ID)
    await client.assignSpeaker({ transcriptId: WEEKLY_SYNC_ID, segmentStarts: await startsOf(client, unknown1), target: { id: mark } })
    await client.undoSpeakerAssignment({ transcriptId: WEEKLY_SYNC_ID, segmentStarts: starts(segments, unknown1), speakerId: unknown1 })
    const item = (await client.listTranscripts()).find(t => t.id === WEEKLY_SYNC_ID)!
    expect(item.speakers).toContain(unknown1)
  })

  test('segments of a deleted speaker go back to unassigned', async () => {
    const client = createFixtureClient({ board: 'unassigned' })
    const { segments } = await client.getTranscript(WEEKLY_SYNC_ID)
    const segmentStarts = starts(segments, UNASSIGNED)
    await client.assignSpeaker({ transcriptId: WEEKLY_SYNC_ID, segmentStarts: await startsOf(client, UNASSIGNED), target: { id: mark } })
    await client.undoSpeakerAssignment({ transcriptId: WEEKLY_SYNC_ID, segmentStarts, speakerId: UNASSIGNED })
    expect(starts((await client.getTranscript(WEEKLY_SYNC_ID)).segments, UNASSIGNED)).toEqual(segmentStarts)
  })
})

describe('the recording for going through a whole review', () => {
  test('has voices with no name, and every one in the list of the recording', async () => {
    const client = createFixtureClient()
    const { segments } = await client.getTranscript(DESIGN_REVIEW_ID)
    const speakers = await client.listSpeakers()
    const ids = new Set(segments.map(effectiveSpeaker))
    expect([...ids].filter(id => !speakers.find(s => s.id === id)?.name).length).toBeGreaterThanOrEqual(3)
    const item = (await client.listTranscripts()).find(t => t.id === DESIGN_REVIEW_ID)!
    expect(new Set(item.speakers)).toEqual(ids)
  })

  test('has the edge cases of the card: no candidates, no clip, a long clip', async () => {
    const answers = Object.values(await createFixtureClient().getSpeakerCandidates(DESIGN_REVIEW_ID))
    expect(answers.some(a => a.candidates.length === 0 && a.clip)).toBe(true)
    expect(answers.some(a => a.candidates.length > 0 && a.clip === null)).toBe(true)
    expect(answers.some(a => a.clip && a.clip.end - a.clip.start === 29)).toBe(true)
  })
})

describe('waveform', () => {
  test('one level per bar, from 0 to 1, louder where someone speaks', async () => {
    const client = createFixtureClient()
    const { segments } = await client.getTranscript(WEEKLY_SYNC_ID)
    const end = segments.at(-1)!.end
    const levels = await client.getWaveform(WEEKLY_SYNC_ID, { bars: 120, start: 0, end: end + 60 })
    expect(levels).toHaveLength(120)
    expect(levels.every(level => level >= 0 && level <= 1)).toBe(true)
    expect(levels.at(-1)).toBeLessThan(0.1)
    expect(Math.max(...levels)).toBeGreaterThan(0.5)
  })

  test('the same every time', async () => {
    const range = { bars: 26, start: 10, end: 14 }
    expect(await createFixtureClient().getWaveform(WEEKLY_SYNC_ID, range))
      .toEqual(await createFixtureClient().getWaveform(WEEKLY_SYNC_ID, range))
  })

  test('nothing to play: the audio is not found', async () => {
    await expect(createFixtureClient({ noAudio: true }).getWaveform(WEEKLY_SYNC_ID, { bars: 2, start: 0, end: 1 }))
      .rejects.toMatchObject({ status: 404 })
  })
})

describe('adding to the queue', () => {
  test('a file waits in the queue under its name, and the listeners hear of it', async () => {
    const client = createFixtureClient()
    const events: QueueUpdate[] = []
    client.subscribeQueueEvents(e => events.push(e))
    const job = await client.addQueueJob({ audioPath: '/in/Team call.final.m4a', whisperModel: null, language: null })
    expect(job).toMatchObject({ title: 'Team call.final', status: 'waiting', language: null })
    expect((await client.getQueue()).jobs.map(j => j.id)).toEqual([job.id])
    expect(events.at(-1)).toMatchObject({ type: 'snapshot', jobs: [{ id: job.id }] })
  })

  test('in a broken installation it is refused as the backend does', async () => {
    const client = createFixtureClient({ noModels: true, brokenInstall: true })
    await expect(client.addQueueJob({ audioPath: '/in/a.mp3', whisperModel: null, language: null })).rejects.toMatchObject({ status: 400, message: NO_MODELS })
    expect((await client.getQueue()).jobs).toEqual([])
  })
})

describe('models', () => {
  const installed = (models: { id: string; installed: boolean }[]) => models.filter(m => m.installed).map(m => m.id)

  test('by default a Whisper model and diarization are there, no alignment model', async () => {
    const models = await createFixtureClient().listModels()
    expect(installed(models)).toEqual(['small', 'large-v3', 'diarize', 'en'])
    expect(models.filter(m => m.kind === 'alignment').map(m => m.id)).toEqual(ALIGNMENT_MODELS.map(m => m.id))
  })

  test('noModels has only the bundled diarization model, installedModels the given ones besides it', async () => {
    expect(installed(await createFixtureClient({ noModels: true }).listModels())).toEqual(['diarize'])
    expect(installed(await createFixtureClient({ installedModels: ['tiny', 'ru'] }).listModels())).toEqual(['tiny', 'diarize', 'ru'])
    expect(installed(await createFixtureClient({ installedModels: ['tiny'], brokenInstall: true }).listModels())).toEqual(['tiny'])
  })

  test('the bundled diarization model is neither downloaded nor deleted', async () => {
    const client = createFixtureClient()
    await expect(client.startModelDownload('diarize')).rejects.toMatchObject({ status: 400 })
    await expect(client.deleteModel('diarize')).rejects.toMatchObject({ status: 400 })
  })

  test('a job is refused for each missing model in the backend order', async () => {
    const add = (options: Parameters<typeof createFixtureClient>[0], whisperModel: string | null, language: string | null) =>
      createFixtureClient(options).addQueueJob({ audioPath: '/in/a.mp3', whisperModel, language })
    await expect(add({}, 'tiny', null)).rejects.toMatchObject({ status: 400, message: 'Whisper model "tiny" is not installed. Download it in Settings.' })
    await expect(add({ installedModels: ['small'], brokenInstall: true }, 'small', null)).rejects.toMatchObject({ status: 400, message: NO_MODELS, code: 'diarization_model_missing' })
    await expect(add({}, 'small', 'ru')).rejects.toMatchObject({ status: 400, message: 'Alignment model for language "ru" is not installed. Download it in Settings.' })
    await expect(add({ installedModels: [...DEFAULT_INSTALLED, 'ru'] }, 'small', 'ru')).resolves.toMatchObject({ language: 'ru' })
    await expect(add({}, 'small', 'en')).resolves.toMatchObject({ whisper_model: 'small' })
  })

  test('a job in a language without an alignment model is refused before its models', async () => {
    const add = (language: string) => createFixtureClient({}).addQueueJob({ audioPath: '/in/a.mp3', whisperModel: 'tiny', language })
    await expect(add('bg')).rejects.toMatchObject({ status: 400, code: 'language_not_supported' })
    await expect(add('xx')).rejects.toMatchObject({ status: 400, code: 'language_not_supported' })
  })
})

describe('model downloads', () => {
  const follow = (client: ReturnType<typeof createFixtureClient>, jobId: string) => new Promise<string[]>(resolve => {
    const seen: string[] = []
    client.watchModelDownload(jobId, event => {
      seen.push(event.type === 'progress' ? String(event.pct) : event.type)
      if (event.type !== 'progress') resolve(seen)
    })
  })

  test('goes up a quarter a step and installs the model', async () => {
    const client = createFixtureClient({ downloadStepMs: 1 })
    const jobId = await client.startModelDownload('cs')
    expect(await follow(client, jobId)).toEqual(['25', '50', '75', '100', 'done'])
    expect((await client.listModels()).find(m => m.id === 'cs')?.installed).toBe(true)
  })

  test('a second start joins the running download', async () => {
    const client = createFixtureClient({ downloadStepMs: 1 })
    expect(await client.startModelDownload('cs')).toBe(await client.startModelDownload('cs'))
  })

  test('downloadFails ends it with an error and nothing installed', async () => {
    const client = createFixtureClient({ downloadStepMs: 1, downloadFails: true })
    const jobId = await client.startModelDownload('cs')
    expect((await follow(client, jobId)).at(-1)).toBe('error')
    expect((await client.listModels()).find(m => m.id === 'cs')?.installed).toBe(false)
  })

  test('a cancel ends it as cancelled; a job that ended is unknown', async () => {
    const client = createFixtureClient({ downloadStepMs: 1000 })
    const jobId = await client.startModelDownload('cs')
    const seen = follow(client, jobId)
    await client.cancelModelDownload('cs', jobId)
    expect(await seen).toEqual(['cancelled'])
    await expect(client.cancelModelDownload('cs', jobId)).rejects.toMatchObject({ status: 404 })
    expect(await follow(client, jobId)).toEqual(['error'])
  })
})

describe('retrying a job', () => {
  const failedOn = (language: string) => queueSnapshot({
    jobs: [
      { ...QUEUE_JOB, id: 'a', status: 'failed', language, error: 'x', error_code: 'alignment_model_missing', error_language: language },
      { ...QUEUE_JOB, id: 'b', status: 'waiting' },
    ],
  })

  test('a failed job waits again at the end of the queue, with no error', async () => {
    const client = createFixtureClient({ installedModels: [...DEFAULT_INSTALLED, 'pt'] })
    client.playEvents({ steps: [{ afterMs: 0, event: failedOn('pt') }] })
    await vi.waitFor(async () => expect((await client.getQueue()).jobs).toHaveLength(2))
    await expect(client.retryQueueJob('a')).resolves.toMatchObject({ status: 'waiting', error_code: null })
    expect((await client.getQueue()).jobs.map(j => j.id)).toEqual(['b', 'a'])
  })

  test('refused while the model is missing, or for a job that has not failed', async () => {
    const client = createFixtureClient()
    client.playEvents({ steps: [{ afterMs: 0, event: failedOn('pt') }] })
    await vi.waitFor(async () => expect((await client.getQueue()).jobs).toHaveLength(2))
    await expect(client.retryQueueJob('a')).rejects.toMatchObject({ status: 400 })
    await expect(client.retryQueueJob('b')).rejects.toMatchObject({ status: 409 })
  })
})

describe('queue controls', () => {
  const withJobs = async () => {
    const client = createFixtureClient()
    client.playEvents({ steps: [{ afterMs: 0, event: queueSnapshot({
      running_job_id: 'a',
      step: 'Transcribing audio…',
      jobs: [{ ...QUEUE_JOB, id: 'a', status: 'running' }, { ...QUEUE_JOB, id: 'b' }, { ...QUEUE_JOB, id: 'c' }],
    }) }] })
    await vi.waitFor(async () => expect((await client.getQueue()).jobs).toHaveLength(3))
    return client
  }

  test('a pause stops the running job, which waits again at its place; start resumes', async () => {
    const client = await withJobs()
    const paused = await client.pauseQueue()
    expect(paused).toMatchObject({ paused: true, running_job_id: null, step: null })
    expect(paused.jobs.map(j => [j.id, j.status])).toEqual([['a', 'waiting'], ['b', 'waiting'], ['c', 'waiting']])
    await expect(client.startQueue()).resolves.toMatchObject({ paused: false, paused_by_recording: false })
  })

  test('a new order lists every job once; anything else is refused', async () => {
    const client = await withJobs()
    expect((await client.reorderQueue(['c', 'a', 'b'])).jobs.map(j => j.id)).toEqual(['c', 'a', 'b'])
    await expect(client.reorderQueue(['a', 'b'])).rejects.toMatchObject({ status: 400 })
    await expect(client.reorderQueue(['a', 'a', 'b'])).rejects.toMatchObject({ status: 400 })
    await expect(client.reorderQueue(['a', 'b', 'x'])).rejects.toMatchObject({ status: 400 })
  })

  test('deleting the running job stops it; an unknown job is a 404', async () => {
    const client = await withJobs()
    await client.deleteQueueJob('a')
    expect(await client.getQueue()).toMatchObject({ running_job_id: null, step: null })
    expect((await client.getQueue()).jobs.map(j => j.id)).toEqual(['b', 'c'])
    await expect(client.deleteQueueJob('a')).rejects.toMatchObject({ status: 404 })
  })

  test('deleting several stops the running one among them and passes over those gone, in one snapshot', async () => {
    const client = await withJobs()
    const seen: string[][] = []
    client.subscribeQueueEvents(event => { if (event.type === 'snapshot') seen.push(event.jobs.map(j => j.id)) })
    await vi.waitFor(() => expect(seen).toHaveLength(1))
    await expect(client.deleteQueueJobs(['a', 'c', 'gone'])).resolves.toBe(2)
    expect(await client.getQueue()).toMatchObject({ running_job_id: null, step: null })
    expect(seen.slice(1)).toEqual([['b']])
  })

  test('listeners get each change as a snapshot', async () => {
    const client = await withJobs()
    const seen: string[][] = []
    client.subscribeQueueEvents(event => { if (event.type === 'snapshot') seen.push(event.jobs.map(j => j.id)) })
    await vi.waitFor(() => expect(seen).toHaveLength(1))
    await client.deleteQueueJob('b')
    expect(seen.at(-1)).toEqual(['a', 'c'])
  })
})

describe('editing a job', () => {
  const withJob = async (status: 'waiting' | 'running', options = {}) => {
    const client = createFixtureClient(options)
    client.playEvents({ steps: [{ afterMs: 0, event: queueSnapshot({ jobs: [{ ...QUEUE_JOB, id: 'a', status, whisper_model: 'small', language: null }] }) }] })
    await vi.waitFor(async () => expect((await client.getQueue()).jobs).toHaveLength(1))
    return client
  }

  test('changes only what is given', async () => {
    const client = await withJob('waiting')
    await expect(client.updateQueueJob('a', { title: 'Standup', language: 'en' })).resolves.toMatchObject({ title: 'Standup', language: 'en', whisper_model: 'small' })
    expect((await client.getQueue()).jobs[0]).toMatchObject({ title: 'Standup', language: 'en' })
  })

  test('refuses a model or an alignment model not installed, and a running job', async () => {
    const client = await withJob('waiting')
    await expect(client.updateQueueJob('a', { whisper_model: 'tiny' })).rejects.toMatchObject({ status: 400 })
    await expect(client.updateQueueJob('a', { language: 'ru' })).rejects.toMatchObject({ status: 400 })
    await expect((await withJob('running')).updateQueueJob('a', { title: 'x' })).rejects.toMatchObject({ status: 409 })
  })
})

describe('the speakers section', () => {
  test('the recordings of a speaker, newest first, with whether their audio is there', async () => {
    const recordings = await createFixtureClient().listSpeakerTranscripts(oliver)
    expect(recordings.map(r => r.id)).toEqual([DESIGN_REVIEW_ID, WEEKLY_SYNC_ID, 5, 7, 10, 14])
    expect(recordings.find(r => r.id === WEEKLY_SYNC_ID)).toMatchObject({ segments: 1, duration_sec: 7, has_audio: true })
    expect(recordings.find(r => r.id === GONE_AUDIO_IDS[0])!.has_audio).toBe(false)
  })

  test('a recording whose file is gone has nothing to play, and no sample comes from it', async () => {
    const client = createFixtureClient()
    expect(client.getRecordingAudioUrl(GONE_AUDIO_IDS[0])).toBeNull()
    expect(client.getRecordingAudioUrl(WEEKLY_SYNC_ID)).toEqual(expect.any(String))
    await expect(client.getSpeakerSample(oliver, GONE_AUDIO_IDS[0])).rejects.toMatchObject({ status: 404 })
  })

  test('two people may share a name', async () => {
    const speakers = await createFixtureClient({ board: 'sameNames' }).listSpeakers()
    expect(speakers.filter(s => s.name === 'Mark Ellis').map(s => s.id)).toEqual([mark, SPEAKER_IDS.mark2])
  })

  test('deleting a speaker leaves their segments Unassigned and takes them off every list', async () => {
    const client = createFixtureClient()
    expect(await client.deleteSpeaker(mark)).toEqual({ segments: 3 + 8, transcripts: 9 })
    expect((await client.listSpeakers()).some(s => s.id === mark)).toBe(false)
    expect(await startsOf(client, UNASSIGNED)).toEqual([5, 8, 38])
    expect((await client.listTranscripts()).some(t => t.speakers.includes(mark))).toBe(false)
    await expect(client.deleteSpeaker(mark)).rejects.toMatchObject({ status: 404 })
  })

  test('merging a speaker gives the other one their segments and takes them off every list', async () => {
    const client = createFixtureClient()
    const before = (await client.listSpeakers()).find(s => s.id === mark)!
    const merged = await client.mergeSpeaker(unknown1, mark)
    expect(merged.segments).toBe(1)
    expect(merged.speaker).toMatchObject({ id: mark, name: 'Mark Ellis', segments: before.segments + 1 })
    expect((await client.listSpeakers()).some(s => s.id === unknown1)).toBe(false)
    expect(await startsOf(client, unknown1)).toEqual([])
    expect(await startsOf(client, mark)).toContain(16)
    expect((await client.listTranscripts()).some(t => t.speakers.includes(unknown1))).toBe(false)
    await expect(client.mergeSpeaker(unknown1, mark)).rejects.toMatchObject({ status: 404 })
  })

  test('a speaker without a name takes the name, handle, colour and photo of the one merged into them', async () => {
    const client = createFixtureClient()
    const merged = await client.mergeSpeaker(lena, unknown1)
    const lenaBefore = (await createFixtureClient().listSpeakers()).find(s => s.id === lena)!
    expect(merged.speaker).toMatchObject({ id: unknown1, name: lenaBefore.name, handle: lenaBefore.handle, color_index: lenaBefore.color_index })
  })

  test('a speaker is not merged into themselves, nor while a transcription or a recording runs', async () => {
    await expect(createFixtureClient().mergeSpeaker(anna, anna)).rejects.toMatchObject({ status: 400, code: 'merge_into_self' })
    for (const changes of [{ running_job_id: 'a' }, { recording: LIVE }]) {
      const client = createFixtureClient()
      client.playEvents({ steps: [{ afterMs: 0, event: queueSnapshot(changes) }] })
      await vi.waitFor(async () => expect(await client.getQueue()).toMatchObject(changes))
      await expect(client.mergeSpeaker(unknown1, anna)).rejects.toMatchObject({ status: 409 })
    }
  })

  test('a speaker is not deleted while a transcription or a recording runs', async () => {
    for (const changes of [{ running_job_id: 'a' }, { recording: LIVE }]) {
      const client = createFixtureClient()
      client.playEvents({ steps: [{ afterMs: 0, event: queueSnapshot(changes) }] })
      await vi.waitFor(async () => expect(await client.getQueue()).toMatchObject(changes))
      await expect(client.deleteSpeaker(anna)).rejects.toMatchObject({ status: 409 })
    }
  })
})

describe('live recording', () => {
  test('lists system audio sources, none when asked for none', async () => {
    expect((await createFixtureClient().listCaptureSources()).map(s => s.label)).toEqual(['System audio (default)', 'AD107 High Definition Audio Controller Digital Stereo (HDMI) [SAMSUNG]', 'WH-1000XM5'])
    await expect(createFixtureClient({ captureSources: [] }).listCaptureSources()).resolves.toEqual([])
  })

  test('lists the microphones', async () => {
    expect((await createFixtureClient().listMicInputs()).map(s => s.label)).toEqual(['C922 Pro Stream Webcam Digital Stereo (IEC958)', 'Maono Dynamic Microphone Analog Stereo'])
  })

  test('a recording is live in the snapshot, pauses a running queue and is queued when it stops', async () => {
    const client = createFixtureClient()
    const live = await client.startRecording({ ...START, title: 'Standup' })
    expect(live).toMatchObject({ phase: 'live', title: 'Standup', mic: { on: true }, system: { on: true } })
    await expect(client.getQueue()).resolves.toMatchObject({ recording: live, paused: true, paused_by_recording: true })
    await expect(client.startRecording(START)).rejects.toMatchObject({ status: 409 })
    await expect(client.stopRecording()).resolves.toMatchObject({ phase: 'stopping' })
    await vi.waitFor(async () => expect(await client.getQueue()).toMatchObject({ recording: null, paused: false, paused_by_recording: false }))
    expect((await client.getQueue()).jobs.at(-1)).toMatchObject({ title: 'Standup', status: 'waiting' })
    await expect(client.stopRecording()).rejects.toMatchObject({ status: 409 })
  })

  test('a queue paused before a recording stays paused after it', async () => {
    const client = createFixtureClient()
    await client.pauseQueue()
    await client.startRecording(START)
    await expect(client.getQueue()).resolves.toMatchObject({ paused: true, paused_by_recording: false })
    await client.stopRecording()
    await vi.waitFor(async () => expect(await client.getQueue()).toMatchObject({ recording: null, paused: true }))
  })

  test('a source that cannot run and a missing model are refused before recording', async () => {
    const client = createFixtureClient()
    await expect(client.startRecording({ ...START, system_source: BROKEN_SOURCE })).rejects.toMatchObject({ status: 400 })
    await expect(client.startRecording({ ...START, mic_device: BROKEN_MIC })).rejects.toMatchObject({ status: 400 })
    await expect(createFixtureClient({ noModels: true }).startRecording(START)).rejects.toMatchObject({ status: 400 })
    await expect(client.getQueue()).resolves.toMatchObject({ recording: null })
  })
})

describe('speaker handles', () => {
  test('named speakers have a handle made from the name, unnamed ones none', async () => {
    const speakers = await createFixtureClient().listSpeakers()
    expect(speakers.find(s => s.id === anna)).toMatchObject({ handle: 'anna.petrova', handle_manual: false })
    expect(speakers.find(s => s.id === unknown1)?.handle).toBeNull()
  })

  test('a new speaker gets a numbered handle when theirs is taken, or the one given', async () => {
    const client = createFixtureClient()
    expect(await client.getHandleSuggestion('Анна Петрова')).toBe('anna.petrova2')
    expect(await client.getHandleSuggestion('Anna Petrova', anna)).toBe('anna.petrova')
    const auto = await client.assignSpeaker({ transcriptId: WEEKLY_SYNC_ID, segmentStarts: [5], target: { name: 'Anna Petrova' } })
    const own = await client.assignSpeaker({ transcriptId: WEEKLY_SYNC_ID, segmentStarts: [8], target: { name: 'Anna Petrova', handle: '@Annie' } })
    const speakers = await client.listSpeakers()
    expect(speakers.find(s => s.id === auto.speakerId)?.handle).toBe('anna.petrova2')
    expect(speakers.find(s => s.id === own.speakerId)).toMatchObject({ handle: 'annie', handle_manual: true })
  })

  test('a speaker made by name is in no recording and has the handle and colour asked for', async () => {
    const client = createFixtureClient()
    const created = await client.createSpeaker({ name: 'Dana Scully', color_index: 3 })
    expect(created).toMatchObject({ name: 'Dana Scully', handle: 'dana.scully', handle_manual: false, color_index: 3, segments: 0, transcripts: 0 })
    expect(await client.createSpeaker({ name: 'Dana', handle: '@Agent' })).toMatchObject({ handle: 'agent', handle_manual: true })
    expect((await client.listSpeakers()).filter(s => s.name?.startsWith('Dana'))).toHaveLength(2)
    const before = (await client.listSpeakers()).length
    await expect(client.createSpeaker({ name: 'Ann', handle: 'agent' })).rejects.toMatchObject({ status: 409, code: 'handle_taken' })
    expect((await client.listSpeakers()).length).toBe(before)
  })

  test('a taken or bad handle is refused with a code and creates no one', async () => {
    const client = createFixtureClient()
    const before = (await client.listSpeakers()).length
    await expect(client.assignSpeaker({ transcriptId: WEEKLY_SYNC_ID, segmentStarts: [5], target: { name: 'Ann', handle: 'ANNA.PETROVA' } }))
      .rejects.toMatchObject({ status: 409, code: 'handle_taken', message: '@anna.petrova is taken by Anna Petrova.' })
    await expect(client.updateSpeaker(mark, { handle: 'иван' })).rejects.toMatchObject({ status: 400, code: 'handle_invalid' })
    await expect(client.updateSpeaker(unknown1, { handle: 'tom' })).rejects.toMatchObject({ status: 400, code: 'handle_needs_name' })
    expect((await client.listSpeakers()).length).toBe(before)
  })

  test('a rename moves an automatic handle, not one set by hand; an empty one goes back', async () => {
    const client = createFixtureClient()
    expect((await client.updateSpeaker(mark, { name: 'Mark Stone' })).handle).toBe('mark.stone')
    expect(await client.updateSpeaker(mark, { handle: 'marky' })).toMatchObject({ handle: 'marky', handle_manual: true })
    expect((await client.updateSpeaker(mark, { name: 'Mark Ellis' })).handle).toBe('marky')
    expect(await client.updateSpeaker(mark, { handle: '' })).toMatchObject({ handle: 'mark.ellis', handle_manual: false })
  })

  test('the MCP server is off until switched on; a data reset turns it off', async () => {
    const client = createFixtureClient()
    expect(await client.getMcpEnabled()).toBe(false)
    expect(await client.setMcpEnabled(true)).toBe(true)
    expect(await client.getMcpEnabled()).toBe(true)
    await client.resetData()
    expect(await client.getMcpEnabled()).toBe(false)
  })

  test('the handle format is for speakers named from then on', async () => {
    const client = createFixtureClient()
    expect(await client.getHandleFormat()).toBe('first.last')
    expect(await client.setHandleFormat('f.last')).toBe('f.last')
    expect(await client.getHandleSuggestion('Olivia Brown')).toBe('o.brown')
    expect((await client.listSpeakers()).find(s => s.id === anna)?.handle).toBe('anna.petrova')
  })
})
