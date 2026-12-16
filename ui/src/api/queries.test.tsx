import { act, renderHook, waitFor } from '@testing-library/react'
import { onlineManager } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { ApiProvider, useApi } from './ApiProvider'
import { ApiError, type ApiClient } from './client'
import { QUEUE_JOB, SPEAKER_IDS, WEEKLY_SYNC_ID, queueSnapshot } from './fixtures/data'
import { EVENT_SCRIPTS } from './fixtures/event-scripts'
import { createFixtureClient, type FixtureClient, type FixtureOptions } from './fixtures/fixture-client'
import {
  AddToQueueError, useAddToQueue, useAssignSpeaker, useBackendConnected, useHandleSuggestion, useDeleteQueueJob, useDeleteSpeaker, useMergeSpeaker, useDeleteTranscripts, useSetOpened, useKeepNote, useModels, useNote, useReadNote, useWriteNote, useQueue, useQueueControl, useQueueEventsSync,
  useReorderQueue, useRetryQueueJob, useSearch, SEARCH_PAGE, useSpeakerCandidates, useSpeakers, useSpeakerTranscripts, useTranscript, useTranscripts,
  useUndoSpeakerAssignment, useUpdateSegmentText, useUpdateTranscriptTitle, useWaveform,
} from './queries'
import { effectiveSpeaker, type QueueUpdate, type SearchResponse } from './types'
import { onMentionChange } from './note-mentions'
import { createMockElectronAPI } from '../platform/electron-api-mock'

const wrapperFor = (client: ApiClient) => ({ children }: { children: ReactNode }) => (
  <ApiProvider client={client}>{children}</ApiProvider>
)

function renderWith<T>(hook: () => T, options?: FixtureOptions) {
  const client = createFixtureClient(options)
  return { client, ...renderHook(hook, { wrapper: wrapperFor(client) }) }
}

describe('reading', () => {
  test('loads the rows', async () => {
    const { result } = renderWith(useTranscripts)
    expect(result.current.isPending).toBe(true)
    await waitFor(() => expect(result.current.data).toHaveLength(16))
  })

  test('stays pending while the backend does not answer', async () => {
    const { result } = renderWith(useTranscripts, { scenario: 'loading' })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(result.current.isPending).toBe(true)
  })

  test('an empty list is data, not an error', async () => {
    const { result } = renderWith(useTranscripts, { scenario: 'empty' })
    await waitFor(() => expect(result.current.data).toEqual([]))
  })

  test('an error reaches the screen at once, without retries', async () => {
    const listTranscripts = vi.fn(() => Promise.reject(new ApiError(500, 'Server error 500')))
    const client = createFixtureClient({ overrides: { listTranscripts } })
    const { result } = renderHook(useTranscripts, { wrapper: wrapperFor(client) })
    await waitFor(() => expect(result.current.isError).toBe(true))
    expect(result.current.error).toMatchObject({ status: 500 })
    expect(listTranscripts).toHaveBeenCalledTimes(1)
  })

  test('useApi needs a provider', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(() => renderHook(useApi)).toThrow(/ApiProvider/)
    vi.restoreAllMocks()
  })
})

describe('changing', () => {
  test('a new title updates the transcript and the list', async () => {
    const { result } = renderWith(() => ({
      list: useTranscripts(),
      transcript: useTranscript(WEEKLY_SYNC_ID),
      rename: useUpdateTranscriptTitle(),
    }))
    await waitFor(() => expect(result.current.transcript.data).toBeDefined())
    await act(() => result.current.rename.mutateAsync({ transcriptId: WEEKLY_SYNC_ID, title: 'Renamed' }))
    await waitFor(() => expect(result.current.transcript.data?.title).toBe('Renamed'))
    await waitFor(() => expect(result.current.list.data?.find(t => t.id === WEEKLY_SYNC_ID)?.title).toBe('Renamed'))
  })

  test('assigning updates the segments and the candidates', async () => {
    const { unknown1, mark } = SPEAKER_IDS
    const { result } = renderWith(() => ({
      transcript: useTranscript(WEEKLY_SYNC_ID),
      candidates: useSpeakerCandidates(WEEKLY_SYNC_ID),
      speakers: useSpeakers(),
      assign: useAssignSpeaker(),
    }))
    await waitFor(() => expect(result.current.candidates.data).toHaveProperty(unknown1))
    await act(() => result.current.assign.mutateAsync({ transcriptId: WEEKLY_SYNC_ID, segmentStarts: [16], target: { id: mark } }))
    await waitFor(() => expect(result.current.candidates.data).not.toHaveProperty(unknown1))
    const segment = result.current.transcript.data?.segments.find(s => s.start === 16)
    expect(segment && effectiveSpeaker(segment)).toBe(mark)
  })

  test('a failed change reaches the caller and changes nothing', async () => {
    const { result } = renderWith(() => ({
      transcript: useTranscript(WEEKLY_SYNC_ID),
      edit: useUpdateSegmentText(),
    }), { overrides: { updateSegmentText: () => Promise.reject(new ApiError(409, 'Busy')) } })
    await waitFor(() => expect(result.current.transcript.data).toBeDefined())
    const text = result.current.transcript.data?.segments[0].text
    await act(async () => {
      await expect(result.current.edit.mutateAsync({ transcriptId: WEEKLY_SYNC_ID, segmentStart: 0, text: 'x' }))
        .rejects.toMatchObject({ status: 409 })
    })
    expect(result.current.transcript.data?.segments[0].text).toBe(text)
  })
})

describe('queue events', () => {
  const setup = () => renderWith(() => {
    useQueueEventsSync()
    return { queue: useQueue(), list: useTranscripts() }
  })

  test('snapshots land in the cache', async () => {
    const { client, result } = setup()
    await waitFor(() => expect(result.current.queue.data?.jobs).toEqual([]))
    act(() => { client.playEvents(EVENT_SCRIPTS.transcribing) })
    await waitFor(() => expect(result.current.queue.data?.jobs).toHaveLength(1))
  })

  test('job_done brings the new recording into the list', async () => {
    const client: FixtureClient = createFixtureClient()
    const { result } = renderHook(() => {
      useQueueEventsSync()
      return useTranscripts()
    }, { wrapper: wrapperFor(client) })
    await waitFor(() => expect(result.current.data).toHaveLength(16))
    act(() => { client.playEvents({ ...EVENT_SCRIPTS.transcribing, steps: EVENT_SCRIPTS.transcribing.steps.map(s => ({ ...s, afterMs: 0 })) }) })
    await waitFor(() => expect(result.current.data).toHaveLength(17))
    expect(result.current.data?.[0].title).toBe('Planning call')
  })

  test('onEvent gets the events, and unmounting ends them', async () => {
    const client = createFixtureClient()
    const events: QueueUpdate[] = []
    const { unmount } = renderHook(() => useQueueEventsSync(e => events.push(e)), { wrapper: wrapperFor(client) })
    await waitFor(() => expect(events).toHaveLength(1))
    unmount()
    client.playEvents({ steps: [{ afterMs: 0, event: EVENT_SCRIPTS.failed.steps[0].event }] })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(events).toHaveLength(1)
  })
})

describe('queue controls', () => {
  const setup = async () => {
    const client = createFixtureClient()
    client.playEvents({ steps: [{ afterMs: 0, event: queueSnapshot({
      jobs: [{ ...QUEUE_JOB, id: 'a' }, { ...QUEUE_JOB, id: 'b', status: 'failed', error: 'x' }],
    }) }] })
    await vi.waitFor(async () => expect((await client.getQueue()).jobs).toHaveLength(2))
    const hooks = renderHook(() => ({
      queue: useQueue(), control: useQueueControl(), reorder: useReorderQueue(), retry: useRetryQueueJob(), remove: useDeleteQueueJob(),
    }), { wrapper: wrapperFor(client) })
    await waitFor(() => expect(hooks.result.current.queue.data?.jobs).toHaveLength(2))
    return hooks.result
  }

  test('pause, start and a new order are in the cache at once', async () => {
    const result = await setup()
    await act(() => result.current.control.mutateAsync('pause'))
    await waitFor(() => expect(result.current.queue.data?.paused).toBe(true))
    await act(() => result.current.control.mutateAsync('start'))
    await waitFor(() => expect(result.current.queue.data?.paused).toBe(false))
    await act(() => result.current.reorder.mutateAsync(['b', 'a']))
    await waitFor(() => expect(result.current.queue.data?.jobs.map(j => j.id)).toEqual(['b', 'a']))
  })

  test('a retry and a delete ask for the queue again', async () => {
    const result = await setup()
    await act(() => result.current.retry.mutateAsync('b'))
    await waitFor(() => expect(result.current.queue.data?.jobs.map(j => [j.id, j.status])).toEqual([['a', 'waiting'], ['b', 'waiting']]))
    await act(() => result.current.remove.mutateAsync('a'))
    await waitFor(() => expect(result.current.queue.data?.jobs.map(j => j.id)).toEqual(['b']))
  })
})

describe('assigning a turn', () => {
  test('a new speaker for a turn of several segments is one speaker, and the answer names it', async () => {
    const { client, result } = renderWith(useAssignSpeaker)
    const before = (await client.listSpeakers()).length
    const { speakerId } = await act(() => result.current.mutateAsync({
      transcriptId: WEEKLY_SYNC_ID, segmentStarts: [5, 8], target: { name: 'Olivia Brown', colorIndex: 2 },
    }))
    const speakers = await client.listSpeakers()
    expect(speakers).toHaveLength(before + 1)
    const created = speakers.find(s => s.name === 'Olivia Brown')!
    expect(created.id).toBe(speakerId)
    expect(created.color_index).toBe(2)
    const { segments } = await client.getTranscript(WEEKLY_SYNC_ID)
    expect(segments.filter(s => effectiveSpeaker(s) === created.id).map(s => s.start)).toEqual([5, 8])
  })

  test('is one request whatever the length of the turn', async () => {
    const client = createFixtureClient()
    const assign = vi.spyOn(client, 'assignSpeaker')
    const listSpeakers = vi.spyOn(client, 'listSpeakers')
    const { result } = renderHook(useAssignSpeaker, { wrapper: wrapperFor(client) })
    await act(() => result.current.mutateAsync({ transcriptId: WEEKLY_SYNC_ID, segmentStarts: [5, 8], target: { id: SPEAKER_IDS.anna } }))
    expect(assign).toHaveBeenCalledOnce()
    expect(listSpeakers.mock.calls.length).toBe(0)
  })
})

describe('undoing an assignment', () => {
  test('refreshes what the assignment changed', async () => {
    const { client, result } = renderWith(() => ({ undo: useUndoSpeakerAssignment(), candidates: useSpeakerCandidates(WEEKLY_SYNC_ID) }))
    const { unknown1, mark } = SPEAKER_IDS
    await waitFor(() => expect(result.current.candidates.data?.[unknown1]).toBeTruthy())
    await client.assignSpeaker({ transcriptId: WEEKLY_SYNC_ID, segmentStarts: [16], target: { id: mark } })
    await act(() => result.current.undo.mutateAsync({ transcriptId: WEEKLY_SYNC_ID, segmentStarts: [16], speakerId: unknown1 }))
    await waitFor(() => expect(result.current.candidates.data?.[unknown1]).toBeTruthy())
  })
})

describe('the note of a recording', () => {
  const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hi' }] }] }
  const setup = () => {
    const client = createFixtureClient()
    const getNote = vi.spyOn(client, 'getNote')
    const view = renderHook(() => ({
      list: useTranscripts(),
      note: useNote(WEEKLY_SYNC_ID),
      keep: useKeepNote(),
      write: useWriteNote(),
      remove: useDeleteTranscripts(),
    }), { wrapper: wrapperFor(client) })
    return { client, getNote, ...view }
  }
  const listed = (rows: { id: number; has_note: boolean }[] | undefined) => rows?.find(row => row.id === WEEKLY_SYNC_ID)?.has_note

  test('loads once, and what the editor has is the note at once', async () => {
    const { result, getNote } = setup()
    await waitFor(() => expect(result.current.note.data?.content).toMatchObject({ type: 'doc' }))
    act(() => result.current.keep(WEEKLY_SYNC_ID, doc))
    await waitFor(() => expect(result.current.note.data?.content).toEqual(doc))
    await act(() => result.current.list.refetch())
    expect(getNote).toHaveBeenCalledTimes(1)
  })

  test('writing it saves from its version, and null deletes; the list follows', async () => {
    const { client, result } = setup()
    await waitFor(() => expect(listed(result.current.list.data)).toBe(true))
    await act(async () => { expect(await result.current.write(WEEKLY_SYNC_ID, null, 1)).toBeNull() })
    await waitFor(() => expect(listed(result.current.list.data)).toBe(false))
    expect((await client.getNote(WEEKLY_SYNC_ID)).content).toBeNull()
    let version: number | null = null
    await act(async () => { version = await result.current.write(WEEKLY_SYNC_ID, doc, null) })
    await waitFor(() => expect(listed(result.current.list.data)).toBe(true))
    expect(await client.getNote(WEEKLY_SYNC_ID)).toMatchObject({ content: doc, version })
    await expect(result.current.write(WEEKLY_SYNC_ID, doc, 1)).rejects.toMatchObject({ status: 409 })
  })

  test('nothing is asked for without a recording', async () => {
    const client = createFixtureClient()
    const getNote = vi.spyOn(client, 'getNote')
    renderHook(() => useNote(null), { wrapper: wrapperFor(client) })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(getNote).not.toHaveBeenCalled()
  })

  test('deleting the recording drops its note', async () => {
    const { result } = setup()
    await waitFor(() => expect(result.current.note.data).toBeTruthy())
    await act(() => result.current.remove.mutateAsync([WEEKLY_SYNC_ID]))
    await waitFor(() => expect(result.current.note.data).toBeUndefined())
  })
})

describe('deleting a recording', () => {
  const setup = (overrides: Partial<ApiClient> = {}) => {
    const client = createFixtureClient({ overrides })
    const getTranscript = vi.spyOn(client, 'getTranscript')
    const view = renderHook(() => ({
      list: useTranscripts(),
      open: useTranscript(WEEKLY_SYNC_ID),
      remove: useDeleteTranscripts(),
    }), { wrapper: wrapperFor(client) })
    return { ...view, getTranscript }
  }
  const has = (rows: { id: number }[] | undefined) => rows?.some(row => row.id === WEEKLY_SYNC_ID)

  test('leaves the list at once and its details are not asked for again', async () => {
    const { result, getTranscript } = setup()
    await waitFor(() => expect(has(result.current.list.data)).toBe(true))
    await waitFor(() => expect(result.current.open.data).toBeTruthy())
    getTranscript.mockClear()
    await act(() => result.current.remove.mutateAsync([WEEKLY_SYNC_ID]))
    await waitFor(() => expect(has(result.current.list.data)).toBe(false))
    await waitFor(() => expect(result.current.list.isFetching).toBe(false))
    expect(getTranscript).not.toHaveBeenCalled()
  })

  test('several leave the list together', async () => {
    const { result } = setup()
    await waitFor(() => expect(result.current.list.data?.length).toBeGreaterThan(2))
    const [first, second, ...rest] = result.current.list.data!.map(row => row.id)
    await act(() => result.current.remove.mutateAsync([first, second]))
    await waitFor(() => expect(result.current.list.data?.map(row => row.id)).toEqual(rest))
  })

  test('a failure reaches the caller and the list stays', async () => {
    const { result } = setup({ deleteTranscripts: () => Promise.reject(new ApiError(500, 'Server error 500')) })
    await waitFor(() => expect(has(result.current.list.data)).toBe(true))
    await act(async () => { await expect(result.current.remove.mutateAsync([WEEKLY_SYNC_ID])).rejects.toThrow('Server error 500') })
    expect(has(result.current.list.data)).toBe(true)
  })
})

describe('marking recordings read or unread', () => {
  const setup = (overrides: Partial<ApiClient> = {}) => {
    const client = createFixtureClient({ overrides })
    const view = renderHook(() => ({ list: useTranscripts(), mark: useSetOpened() }), { wrapper: wrapperFor(client) })
    return view
  }
  const openedOf = (rows: { id: number; opened: boolean }[] | undefined, ids: number[]) => rows?.filter(row => ids.includes(row.id)).map(row => row.opened)

  test('several change together', async () => {
    const { result } = setup()
    await waitFor(() => expect(result.current.list.data?.length).toBeGreaterThan(2))
    const ids = result.current.list.data!.slice(0, 2).map(row => row.id)
    await act(() => result.current.mark.mutateAsync({ transcriptIds: ids, opened: false }))
    await waitFor(() => expect(openedOf(result.current.list.data, ids)).toEqual([false, false]))
    await act(() => result.current.mark.mutateAsync({ transcriptIds: ids, opened: true }))
    await waitFor(() => expect(openedOf(result.current.list.data, ids)).toEqual([true, true]))
  })

  test('all go back when the request fails', async () => {
    const { result } = setup({ setTranscriptsOpened: () => Promise.reject(new ApiError(500, 'Server error 500')) })
    await waitFor(() => expect(result.current.list.data?.length).toBeGreaterThan(2))
    const ids = result.current.list.data!.slice(0, 2).map(row => row.id)
    const before = openedOf(result.current.list.data, ids)
    await act(async () => { await expect(result.current.mark.mutateAsync({ transcriptIds: ids, opened: !before![0] })).rejects.toThrow() })
    await waitFor(() => expect(openedOf(result.current.list.data, ids)).toEqual(before))
  })
})

describe('the speakers section', () => {
  const { mark } = SPEAKER_IDS

  test('the recordings of a speaker; none asked for with no speaker', async () => {
    const listSpeakerTranscripts = vi.fn(createFixtureClient().listSpeakerTranscripts)
    const client = createFixtureClient({ overrides: { listSpeakerTranscripts } })
    const { result, rerender } = renderHook(({ id }: { id: string | null }) => useSpeakerTranscripts(id), {
      wrapper: wrapperFor(client), initialProps: { id: null as string | null },
    })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(listSpeakerTranscripts).not.toHaveBeenCalled()
    rerender({ id: mark })
    await waitFor(() => expect(result.current.data?.[0]).toMatchObject({ id: WEEKLY_SYNC_ID, has_audio: true }))
  })

  test('deleting a speaker takes them off the list and leaves their segments Unassigned', async () => {
    const client = createFixtureClient()
    const { result } = renderHook(() => ({
      speakers: useSpeakers(),
      open: useTranscript(WEEKLY_SYNC_ID),
      recordings: useSpeakerTranscripts(mark),
      remove: useDeleteSpeaker(),
    }), { wrapper: wrapperFor(client) })
    await waitFor(() => expect(result.current.recordings.data).toBeTruthy())
    await waitFor(() => expect(result.current.open.data).toBeTruthy())
    await act(() => result.current.remove.mutateAsync(mark))
    await waitFor(() => expect(result.current.speakers.data?.some(s => s.id === mark)).toBe(false))
    await waitFor(() => expect(result.current.open.data?.segments.filter(s => s.unassigned).map(s => s.start)).toEqual([5, 8, 38]))
  })

  test('merging a speaker takes them off the list and gives their segments to the other one', async () => {
    const client = createFixtureClient()
    const { result } = renderHook(() => ({
      speakers: useSpeakers(),
      open: useTranscript(WEEKLY_SYNC_ID),
      merge: useMergeSpeaker(),
    }), { wrapper: wrapperFor(client) })
    await waitFor(() => expect(result.current.open.data).toBeTruthy())
    await waitFor(() => expect(result.current.speakers.data).toBeTruthy())
    const marks = result.current.speakers.data!.find(s => s.id === mark)!.segments
    await act(() => result.current.merge.mutateAsync({ speakerId: SPEAKER_IDS.unknown1, intoId: mark }))
    await waitFor(() => expect(result.current.speakers.data?.some(s => s.id === SPEAKER_IDS.unknown1)).toBe(false))
    expect(result.current.speakers.data?.find(s => s.id === mark)?.segments).toBe(marks + 1)
    await waitFor(() => expect(result.current.open.data?.segments.find(s => s.start === 16)?.speaker_resolved).toBe(mark))
  })

  const mentioning = (id: string, label: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'mention', attrs: { kind: 'speaker', id, label } }] }] })

  test('merging a speaker moves their mentions in notes kept here, and tells the open editors', async () => {
    const client = createFixtureClient()
    await client.saveNote(WEEKLY_SYNC_ID, mentioning(SPEAKER_IDS.unknown1, 'Speaker 3'), 1)
    const heard = vi.fn()
    const stop = onMentionChange(heard)
    const { result } = renderHook(() => ({ note: useNote(WEEKLY_SYNC_ID), merge: useMergeSpeaker() }), { wrapper: wrapperFor(client) })
    await waitFor(() => expect(result.current.note.data?.content).toBeTruthy())
    await act(() => result.current.merge.mutateAsync({ speakerId: SPEAKER_IDS.unknown1, intoId: mark }))
    stop()
    expect(heard).toHaveBeenCalledWith({ kind: 'merge', from: SPEAKER_IDS.unknown1, into: mark })
    await waitFor(() => expect(result.current.note.data?.content).toEqual(mentioning(mark, 'Speaker 3')))
    expect((await client.getNote(WEEKLY_SYNC_ID)).content).toEqual(mentioning(mark, 'Speaker 3'))
  })

  test('deleting a speaker makes their mentions the name they had, as text', async () => {
    const client = createFixtureClient()
    await client.saveNote(WEEKLY_SYNC_ID, mentioning(mark, 'Mark'), 1)
    const heard = vi.fn()
    const stop = onMentionChange(heard)
    const { result } = renderHook(() => ({ speakers: useSpeakers(), note: useNote(WEEKLY_SYNC_ID), remove: useDeleteSpeaker() }), { wrapper: wrapperFor(client) })
    await waitFor(() => expect(result.current.note.data?.content).toBeTruthy())
    await waitFor(() => expect(result.current.speakers.data).toBeTruthy())
    await act(() => result.current.remove.mutateAsync(mark))
    stop()
    const name = 'Mark Ellis'
    const asText = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: name }] }] }
    expect(heard).toHaveBeenCalledWith({ kind: 'delete', id: mark, name })
    await waitFor(() => expect(result.current.note.data?.content).toEqual(asText))
    expect((await client.getNote(WEEKLY_SYNC_ID)).content).toEqual(asText)
  })

  test('a refused merge changes nothing in the list', async () => {
    const busy = createFixtureClient({ overrides: { mergeSpeaker: () => Promise.reject(new ApiError(409, 'A transcription is in progress')) } })
    const { result } = renderHook(() => ({ speakers: useSpeakers(), merge: useMergeSpeaker() }), { wrapper: wrapperFor(busy) })
    await waitFor(() => expect(result.current.speakers.data).toBeTruthy())
    await act(async () => { await expect(result.current.merge.mutateAsync({ speakerId: SPEAKER_IDS.unknown1, intoId: mark })).rejects.toThrow('A transcription is in progress') })
    expect(result.current.speakers.data?.some(s => s.id === SPEAKER_IDS.unknown1)).toBe(true)
  })

  test('a speaker already gone counts as deleted; another failure reaches the caller', async () => {
    const gone = createFixtureClient({ overrides: { deleteSpeaker: () => Promise.reject(new ApiError(404, 'Speaker not found')) } })
    const first = renderHook(useDeleteSpeaker, { wrapper: wrapperFor(gone) })
    await expect(act(() => first.result.current.mutateAsync(mark))).resolves.toBeUndefined()
    const busy = createFixtureClient({ overrides: { deleteSpeaker: () => Promise.reject(new ApiError(409, 'A transcription is in progress')) } })
    const second = renderHook(() => ({ speakers: useSpeakers(), remove: useDeleteSpeaker() }), { wrapper: wrapperFor(busy) })
    await waitFor(() => expect(second.result.current.speakers.data).toBeTruthy())
    await act(async () => { await expect(second.result.current.remove.mutateAsync(mark)).rejects.toThrow('A transcription is in progress') })
    expect(second.result.current.speakers.data?.some(s => s.id === mark)).toBe(true)
  })
})

describe('the connection to the backend', () => {
  const setup = () => {
    const client = createFixtureClient()
    const view = renderHook(() => {
      useQueueEventsSync()
      return { connected: useBackendConnected(), list: useTranscripts() }
    }, { wrapper: wrapperFor(client) })
    return { client, ...view }
  }

  test('counts as there until it is lost, and is there again after', async () => {
    const { client, result } = setup()
    expect(result.current.connected).toBe(true)
    act(() => client.setConnected(false))
    await waitFor(() => expect(result.current.connected).toBe(false))
    act(() => client.setConnected(true))
    await waitFor(() => expect(result.current.connected).toBe(true))
  })

  test('being back refreshes what was missed', async () => {
    const { client, result } = setup()
    await waitFor(() => expect(result.current.list.data).toHaveLength(16))
    const list = vi.spyOn(client, 'listTranscripts')
    act(() => client.setConnected(false))
    expect(list).not.toHaveBeenCalled()
    act(() => client.setConnected(true))
    await waitFor(() => expect(list).toHaveBeenCalled())
  })

  test('being back clears an error of a first load', async () => {
    const client = createFixtureClient()
    const list = vi.spyOn(client, 'listTranscripts').mockRejectedValueOnce(new ApiError(0, 'Failed to fetch'))
    const { result } = renderHook(() => {
      useQueueEventsSync()
      return useTranscripts()
    }, { wrapper: wrapperFor(client) })
    await waitFor(() => expect(result.current.isError).toBe(true))
    act(() => client.setConnected(false))
    act(() => client.setConnected(true))
    await waitFor(() => expect(result.current.data).toHaveLength(16))
    expect(list).toHaveBeenCalledTimes(2)
  })

  // With the backend away a save fails, so the cache holds the only copy of what was typed.
  test.each([true, false])('being back keeps the note as typed, for an export too (the note shown: %s)', async shown => {
    const typed = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Not saved yet' }] }] }
    const client = createFixtureClient()
    const { result, rerender } = renderHook(({ id }: { id: number | null }) => {
      useQueueEventsSync()
      return { note: useNote(id), keep: useKeepNote(), read: useReadNote(), list: useTranscripts() }
    }, { wrapper: wrapperFor(client), initialProps: { id: WEEKLY_SYNC_ID as number | null } })
    await waitFor(() => expect(result.current.note.data).toBeTruthy())
    await waitFor(() => expect(result.current.list.data).toBeTruthy())
    act(() => client.setConnected(false))
    act(() => result.current.keep(WEEKLY_SYNC_ID, typed))
    if (!shown) rerender({ id: null })
    const getNote = vi.spyOn(client, 'getNote')
    const list = vi.spyOn(client, 'listTranscripts')
    act(() => client.setConnected(true))
    await waitFor(() => expect(list).toHaveBeenCalled())
    await act(async () => { expect((await result.current.read(WEEKLY_SYNC_ID)).content).toEqual(typed) })
    expect(getNote).not.toHaveBeenCalled()
  })

  test('being back still loads a note that failed to load', async () => {
    const client = createFixtureClient()
    vi.spyOn(client, 'getNote').mockRejectedValueOnce(new ApiError(0, 'Failed to fetch'))
    const { result } = renderHook(() => {
      useQueueEventsSync()
      return useNote(WEEKLY_SYNC_ID)
    }, { wrapper: wrapperFor(client) })
    await waitFor(() => expect(result.current.isError).toBe(true))
    act(() => client.setConnected(false))
    act(() => client.setConnected(true))
    await waitFor(() => expect(result.current.data?.content).toBeTruthy())
  })
})

describe('waveform', () => {
  test('loads the levels of a stretch', async () => {
    const { result } = renderWith(() => useWaveform(WEEKLY_SYNC_ID, { bars: 4, start: 0, end: 20 }))
    await waitFor(() => expect(result.current.data).toHaveLength(4))
  })

  test('asks for nothing with no recording or no length yet', () => {
    const getWaveform = vi.fn()
    const options = { overrides: { getWaveform } }
    renderWith(() => useWaveform(null, { bars: 4, start: 0, end: 20 }), options)
    renderWith(() => useWaveform(WEEKLY_SYNC_ID, { bars: 4, start: 0, end: 0 }), options)
    expect(getWaveform).not.toHaveBeenCalled()
  })
})

describe('models', () => {
  test('reads the catalog with what is downloaded, and again when a screen mounts', async () => {
    const client = createFixtureClient({ installedModels: ['tiny', 'diarize'] })
    const list = vi.spyOn(client, 'listModels')
    const wrapper = wrapperFor(client)
    const first = renderHook(useModels, { wrapper })
    await waitFor(() => expect(first.result.current.data?.filter(m => m.installed).map(m => m.id)).toEqual(['tiny', 'diarize']))
    renderHook(useModels, { wrapper })
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2))
  })
})

describe('adding files to the queue', () => {
  afterEach(() => vi.unstubAllGlobals())

  const files = (...paths: string[]) => paths.map(audioPath => ({ audioPath, title: null }))

  test('one job per file, in the order given, all with the model and language given', async () => {
    const { client, result } = renderWith(useAddToQueue)
    const add = vi.spyOn(client, 'addQueueJob')
    await act(() => result.current.mutateAsync({
      files: [{ audioPath: '/in/b.mp3', title: 'Standup' }, { audioPath: '/in/a.wav', title: null }],
      whisperModel: 'small',
      language: 'en',
    }))
    expect(add.mock.calls.map(([job]) => job)).toEqual([
      { audioPath: '/in/b.mp3', whisperModel: 'small', language: 'en', title: 'Standup' },
      { audioPath: '/in/a.wav', whisperModel: 'small', language: 'en', title: null },
    ])
    expect((await client.getQueue()).jobs.map(job => [job.audio_path, job.title])).toEqual([['/in/b.mp3', 'Standup'], ['/in/a.wav', 'a']])
  })

  test('the settings play no part: what is not given is the backend\'s', async () => {
    const bridge = createMockElectronAPI()
    await bridge.writeSettings({ ...await bridge.readSettings(), transcribeModel: 'small', transcribeLang: 'de' })
    vi.stubGlobal('electronAPI', bridge)
    const { client, result } = renderWith(useAddToQueue)
    const add = vi.spyOn(client, 'addQueueJob')
    await act(() => result.current.mutateAsync({ files: files('/in/a.mp3'), whisperModel: null, language: null }))
    expect(add).toHaveBeenCalledWith({ audioPath: '/in/a.mp3', whisperModel: null, language: null, title: null })
  })

  test('stops at the first refusal and says how many went in', async () => {
    const client = createFixtureClient()
    let calls = 0
    const add = client.addQueueJob
    client.addQueueJob = job => (++calls === 2 ? Promise.reject(new ApiError(400, '"b.mp3" could not be read.', 'audio_not_readable')) : add(job))
    const { result } = renderHook(useAddToQueue, { wrapper: wrapperFor(client) })
    const failure = await act(() => result.current.mutateAsync({ files: files('/in/a.mp3', '/in/b.mp3', '/in/c.mp3'), whisperModel: null, language: null }).catch(error => error))
    expect(failure).toBeInstanceOf(AddToQueueError)
    expect(failure).toMatchObject({ added: 1, message: '"b.mp3" could not be read.', error: { status: 400 } })
    expect(calls).toBe(2)
  })
})

// The backend is on 127.0.0.1: the network of the computer going away (an
// offline event in the window) must neither pause nor refetch anything.
describe('without the network of the computer', () => {
  beforeEach(() => onlineManager.setOnline(false))
  afterEach(() => onlineManager.setOnline(true))

  const files = [{ audioPath: '/in/a.mp3', title: null }]

  test('a read reaches the backend', async () => {
    const listTranscripts = vi.fn(createFixtureClient().listTranscripts)
    const { result } = renderWith(useTranscripts, { overrides: { listTranscripts } })
    await waitFor(() => expect(result.current.data).toHaveLength(16))
    expect(listTranscripts).toHaveBeenCalledTimes(1)
  })

  test('a change reaches the backend', async () => {
    const { client, result } = renderWith(useAddToQueue)
    const add = vi.spyOn(client, 'addQueueJob')
    act(() => result.current.mutate({ files, whisperModel: null, language: null }))
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(add).toHaveBeenCalledTimes(1)
  })

  test('a refusal of the backend reaches the screen', async () => {
    const addQueueJob = vi.fn(() => Promise.reject(new ApiError(400, '"a.mp3" could not be read.', 'audio_not_readable')))
    const { result } = renderWith(useAddToQueue, { overrides: { addQueueJob } })
    act(() => result.current.mutate({ files, whisperModel: null, language: null }))
    await waitFor(() => expect(result.current.isError).toBe(true))
    expect(result.current.error).toMatchObject({ added: 0, error: { status: 400 } })
  })

  test('the network coming back refetches nothing', async () => {
    onlineManager.setOnline(true)
    const listTranscripts = vi.fn(createFixtureClient().listTranscripts)
    const { result } = renderWith(useTranscripts, { overrides: { listTranscripts } })
    await waitFor(() => expect(result.current.data).toHaveLength(16))
    act(() => onlineManager.setOnline(false))
    act(() => onlineManager.setOnline(true))
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(listTranscripts).toHaveBeenCalledTimes(1)
  })
})

describe('handle suggestions', () => {
  test('each name typed is asked for at once, with no pause after typing', async () => {
    const client = createFixtureClient()
    const ask = vi.spyOn(client, 'getHandleSuggestion')
    const { result, rerender } = renderHook(({ name }) => useHandleSuggestion(name), { wrapper: wrapperFor(client), initialProps: { name: 'O' } })
    rerender({ name: 'Ol' })
    rerender({ name: 'Oli' })
    await waitFor(() => expect(result.current.data).toBe('oli'))
    expect(ask.mock.calls.map(([name]) => name)).toEqual(['O', 'Ol', 'Oli'])
  })

  test('a blank name asks nothing', async () => {
    const client = createFixtureClient()
    const ask = vi.spyOn(client, 'getHandleSuggestion')
    renderHook(() => useHandleSuggestion('   '), { wrapper: wrapperFor(client) })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(ask).not.toHaveBeenCalled()
  })
})

describe('searching', () => {
  const page = (ids: number[], total: number): SearchResponse => ({
    recordings: ids.map(id => ({ recording_id: id, title: `Recording ${id}`, created_at: '2026-11-01T10:00:00', duration_sec: 60, hit_count: 1, hits: [] })),
    speakers: [],
    total_hits: total,
    total_recordings: total,
  })

  test('asks nothing for less than two characters, or while closed', async () => {
    const search = vi.fn(() => Promise.resolve(page([], 0)))
    const client = createFixtureClient({ overrides: { search } })
    const { rerender } = renderHook(({ q, open }) => useSearch({ q }, open), {
      wrapper: wrapperFor(client), initialProps: { q: ' l ', open: true },
    })
    rerender({ q: 'launch', open: false })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(search).not.toHaveBeenCalled()
  })

  test('finds on fixtures, with the filters as the API takes them', async () => {
    const search = vi.fn(() => Promise.resolve(page([1], 1)))
    const client = createFixtureClient({ overrides: { search } })
    const { result } = renderHook(() => useSearch({ q: ' launch ', speaker: 'anna', from: '2026-11-01', to: '2026-11-30' }, true), { wrapper: wrapperFor(client) })
    await waitFor(() => expect(result.current.data?.pages).toHaveLength(1))
    expect(search).toHaveBeenCalledWith({ q: 'launch', speaker: 'anna', from: '2026-11-01', to: '2026-11-30', limit: SEARCH_PAGE, offset: 0 })
  })

  test('without words, a filter alone asks for its recordings, the newest first whatever the order', async () => {
    const search = vi.fn(() => Promise.resolve(page([1], 1)))
    const client = createFixtureClient({ overrides: { search } })
    const { result } = renderHook(() => useSearch({ q: ' l ', speaker: 'anna', sort: 'relevance' }, true), { wrapper: wrapperFor(client) })
    await waitFor(() => expect(result.current.data?.pages).toHaveLength(1))
    expect(search).toHaveBeenCalledWith({ q: '', speaker: 'anna', limit: SEARCH_PAGE, offset: 0 })
  })

  test('without words or a filter, nothing is asked', async () => {
    const search = vi.fn(() => Promise.resolve(page([], 0)))
    const client = createFixtureClient({ overrides: { search } })
    renderHook(() => useSearch({ q: '', speaker: undefined, from: undefined }, true), { wrapper: wrapperFor(client) })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(search).not.toHaveBeenCalled()
  })

  test('another order is another search, from the first page', async () => {
    const search = vi.fn(() => Promise.resolve(page([1], 1)))
    const client = createFixtureClient({ overrides: { search } })
    const { result, rerender } = renderHook(({ sort }) => useSearch({ q: 'launch', sort }, true), {
      wrapper: wrapperFor(client), initialProps: { sort: 'relevance' as 'relevance' | 'newest' },
    })
    await waitFor(() => expect(result.current.data?.pages).toHaveLength(1))
    expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ sort: 'relevance', offset: 0 }))
    rerender({ sort: 'newest' })
    await waitFor(() => expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ sort: 'newest', offset: 0 })))
  })

  test('the next page starts after the recordings loaded, until all are there', async () => {
    const search = vi.fn(({ offset = 0 }: { offset?: number }) => Promise.resolve(page(
      Array.from({ length: Math.min(SEARCH_PAGE, 25 - offset) }, (_, i) => offset + i), 25,
    )))
    const client = createFixtureClient({ overrides: { search } })
    const { result } = renderHook(() => useSearch({ q: 'launch' }, true), { wrapper: wrapperFor(client) })
    await waitFor(() => expect(result.current.hasNextPage).toBe(true))
    await act(() => result.current.fetchNextPage())
    expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ offset: SEARCH_PAGE }))
    await waitFor(() => expect(result.current.hasNextPage).toBe(false))
  })

  test('a refused query reaches the screen once, with the backend\'s words', async () => {
    const search = vi.fn(() => Promise.reject(new ApiError(400, 'A quote is not closed: close it or remove it')))
    const client = createFixtureClient({ overrides: { search } })
    const { result } = renderHook(() => useSearch({ q: '"launch' }, true), { wrapper: wrapperFor(client) })
    await waitFor(() => expect(result.current.isError).toBe(true))
    expect(result.current.error).toMatchObject({ status: 400, message: 'A quote is not closed: close it or remove it' })
    expect(search).toHaveBeenCalledTimes(1)
  })

  test('the fixtures find words in titles, segments and notes', async () => {
    const client = createFixtureClient()
    const answer = await client.search({ q: 'release' })
    expect(answer.recordings.length).toBeGreaterThan(0)
    expect(new Set(answer.recordings.flatMap(r => r.hits.map(h => h.kind)))).toContain('segment')
    await expect(client.search({ q: 'x' })).rejects.toMatchObject({ status: 400 })
  })
})
