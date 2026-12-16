import { describe, expect, it } from 'vitest'
import { ApiError } from '../api/client'
import type { SearchRecording, SearchResponse, Speaker } from '../api/types'
import { dateRange, filterSpeakers, hitKey, moveActive, optionKeys, panelRecording, panelState, recordingKey, suggestionsOf, type SearchStatus } from './search-state'

const ANNA: Speaker = { id: 'anna', name: 'Anna Petrova', handle: 'anna', handle_manual: false, color_index: 4, photo: null, photo_url: null, emails: [], segments: 3, transcripts: 1, duration_sec: 30, last_seen: '' }
const NONAME: Speaker = { ...ANNA, id: 'noname', name: null, handle: null }

const segment = { start: 72.4, end: 75, speaker_id: 'anna', speaker_name: 'Anna Petrova', speaker_handle: 'anna', unassigned: false, block: null }
const RECORDING: SearchRecording = {
  recording_id: 7, title: 'Weekly sync', created_at: '2026-10-04T14:03:00', duration_sec: 3130, hit_count: 5,
  hits: [
    { kind: 'title', snippet: 'Weekly sync', highlights: [[0, 6]], start: null, end: null, speaker_id: null, speaker_name: null, speaker_handle: null, unassigned: false, block: null },
    { kind: 'segment', snippet: 'the launch', highlights: [[4, 10]], ...segment },
    { kind: 'segment', snippet: 'a gap', highlights: [[2, 5]], ...segment, speaker_id: null, speaker_name: null, speaker_handle: null, unassigned: true },
    { kind: 'segment', snippet: 'no name', highlights: [[0, 2]], ...segment, speaker_id: 'noname', speaker_name: null, speaker_handle: null },
    { kind: 'note', snippet: 'Ask about it', highlights: [[0, 3]], start: null, end: null, speaker_id: null, speaker_name: null, speaker_handle: null, unassigned: false, block: 2 },
  ],
}
const answer = (recordings: SearchRecording[], speakers: SearchResponse['speakers'] = []): SearchResponse => ({
  recordings, speakers, total_hits: 5, total_recordings: recordings.length,
})

describe('date range', () => {
  it('covers the presets up to today, both ends included', () => {
    expect(dateRange({ preset: 'today' }, '2026-12-02')).toEqual({ from: '2026-12-02', to: '2026-12-02' })
    expect(dateRange({ preset: 'week' }, '2026-12-02')).toEqual({ from: '2026-11-26', to: '2026-12-02' })
    expect(dateRange({ preset: 'month' }, '2026-03-01')).toEqual({ from: '2026-01-31', to: '2026-03-01' })
    expect(dateRange({ preset: 'year' }, '2026-01-01')).toEqual({ from: '2026-01-01', to: '2026-01-01' })
  })

  it('passes a range of one\'s own as it is, open ends too', () => {
    expect(dateRange({ preset: 'custom', from: '2026-11-02' }, '2026-12-02')).toEqual({ from: '2026-11-02', to: undefined })
    expect(dateRange(null, '2026-12-02')).toEqual({})
  })
})

describe('speakers', () => {
  it('offers only named speakers, by name, in their colours', () => {
    expect(filterSpeakers([NONAME, ANNA])).toEqual([{ id: 'anna', name: 'Anna Petrova', handle: 'anna', color: 5, photo: null }])
  })

  it('suggests the speakers an answer names, as they are known', () => {
    const known = filterSpeakers([ANNA])
    expect(suggestionsOf(answer([], [{ id: 'anna', name: 'Anna Petrova', handle: 'anna' }, { id: 'gone', name: 'Gone', handle: 'gone' }]), known)).toEqual(known)
  })
})

describe('a recording in the panel', () => {
  const shown = panelRecording(RECORDING, [ANNA, NONAME])

  it('writes its date and length as the app does', () => {
    expect(shown).toMatchObject({ id: 7, title: 'Weekly sync', date: '4 Oct 2026', duration: '52:10', hitCount: 5 })
  })

  it('gives each hit a key, its time and its speaker as the editor shows them', () => {
    expect(shown.hits.map(hit => [hit.key, hit.kind, hit.time, hit.speaker])).toEqual([
      [hitKey(7, 0), 'title', undefined, undefined],
      [hitKey(7, 1), 'segment', '01:12', { name: 'Anna Petrova', color: 5, photo: null }],
      [hitKey(7, 2), 'segment', '01:12', { kind: 'unassigned', name: 'Unassigned' }],
      [hitKey(7, 3), 'segment', '01:12', { kind: 'unknown', name: 'Unknown speaker' }],
      [hitKey(7, 4), 'note', undefined, undefined],
    ])
  })
})

describe('the options of the results', () => {
  it('are the hits, or a recording itself when it has none', () => {
    const withHits = panelRecording(RECORDING, [])
    const bare = panelRecording({ ...RECORDING, recording_id: 8, hit_count: 0, hits: [] }, [])
    expect(optionKeys([withHits, bare])).toEqual([0, 1, 2, 3, 4].map(i => hitKey(7, i)).concat(recordingKey(8)))
    expect(new Set([recordingKey(7), ...withHits.hits.map(hit => hit.key)]).size).toBe(6)
  })
})

describe('arrow keys', () => {
  const keys = ['a', 'b', 'c']
  it('start at an end and stop at the other', () => {
    expect(moveActive(keys, null, 1)).toBe('a')
    expect(moveActive(keys, null, -1)).toBe('c')
    expect(moveActive(keys, 'b', 1)).toBe('c')
    expect(moveActive(keys, 'c', 1)).toBe('c')
    expect(moveActive(keys, 'a', -1)).toBe('a')
    expect(moveActive(keys, 'gone', 1)).toBe('a')
    expect(moveActive([], 'a', 1)).toBeNull()
  })
})

describe('what the panel shows', () => {
  const status = (over: Partial<SearchStatus>): SearchStatus => ({
    query: 'launch', filtered: false, pages: undefined, pending: false, error: null, nextPageError: false, hasNextPage: false, fetchingNextPage: false, ...over,
  })

  it('a hint under two characters, whatever came before', () => {
    expect(panelState(status({ query: ' l ', pages: [answer([RECORDING])] }), [])).toEqual({ status: 'hint' })
  })

  it('without words, the recordings a filter keeps', () => {
    const bare = { ...RECORDING, hit_count: 0, hits: [] }
    expect(panelState(status({ query: ' l ', filtered: true, pending: true }), [])).toEqual({ status: 'loading' })
    expect(panelState(status({ query: '', filtered: true, pages: [answer([])] }), [])).toEqual({ status: 'empty' })
    const results = panelState(status({ query: '', filtered: true, pages: [answer([bare])] }), [])
    expect(results).toMatchObject({ status: 'results', recordings: [{ id: 7, key: recordingKey(7), hitCount: 0, hits: [] }] })
  })

  it('loading until the first answer', () => {
    expect(panelState(status({ pending: true }), [])).toEqual({ status: 'loading' })
  })

  it('a refusal in the backend\'s words, a failure otherwise', () => {
    expect(panelState(status({ error: new ApiError(400, 'A quote is not closed') }), [])).toEqual({ status: 'refused', message: 'A quote is not closed' })
    expect(panelState(status({ error: new TypeError('Failed to fetch') }), [])).toEqual({ status: 'failed' })
  })

  it('nothing found', () => {
    expect(panelState(status({ pages: [answer([])] }), [])).toEqual({ status: 'empty' })
  })

  it('the recordings of every page, and what comes after them', () => {
    const pages = [answer([RECORDING]), answer([{ ...RECORDING, recording_id: 8 }])]
    const results = panelState(status({ pages, hasNextPage: true }), [ANNA])
    expect(results).toMatchObject({ status: 'results', more: 'idle' })
    expect(results.status === 'results' && results.recordings.map(r => r.id)).toEqual([7, 8])
    expect(panelState(status({ pages, fetchingNextPage: true }), [])).toMatchObject({ more: 'loading' })
    expect(panelState(status({ pages, error: new TypeError('x'), nextPageError: true }), [])).toMatchObject({ status: 'results', more: 'failed' })
    expect(panelState(status({ pages }), [])).toMatchObject({ more: 'none' })
  })
})
