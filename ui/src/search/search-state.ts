// What the titlebar search shows, worked out from the query, the filters and the
// answers of GET /search: pure, so it is tested without a screen.
import { ApiError } from '../api/client'
import type { SearchHit, SearchRecording, SearchResponse, Speaker } from '../api/types'
import { addDays, formatDay, type Day } from '../components/Calendar/calendar-days'
import type { DateFilter } from '../components/DateFilterMenu/DateFilterMenu'
import type { PanelRecording, SearchPanelState } from '../components/SearchPanel/SearchPanel'
import type { FilterSpeaker } from '../components/SpeakerFilterMenu/SpeakerFilterMenu'
import { formatClock, formatDuration } from '../media/timeline'
import { speakerColor } from '../styles/speaker-colors'

// The query is sent from this many characters, as the backend takes it.
export const MIN_QUERY = 2

// The days a date filter covers, both included, as GET /search takes them.
export function dateRange(filter: DateFilter | null, today: Day): { from?: Day; to?: Day } {
  if (!filter) return {}
  switch (filter.preset) {
    case 'today': return { from: today, to: today }
    case 'week': return { from: addDays(today, -6), to: today }
    case 'month': return { from: addDays(today, -29), to: today }
    case 'year': return { from: `${today.slice(0, 4)}-01-01`, to: today }
    case 'custom': return { from: filter.from, to: filter.to }
  }
}

// The speakers a search can be filtered by: those with a name, and so a handle.
export function filterSpeakers(speakers: readonly Speaker[]): FilterSpeaker[] {
  return speakers
    .filter(speaker => speaker.name && speaker.handle)
    .map(speaker => ({ id: speaker.id, name: speaker.name!, handle: speaker.handle!, color: speakerColor(speaker.color_index), photo: speaker.photo_url }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

// The speakers an answer names, as they are known, in its order.
export function suggestionsOf(answer: SearchResponse | undefined, known: readonly FilterSpeaker[]): FilterSpeaker[] {
  return (answer?.speakers ?? []).flatMap(found => known.filter(speaker => speaker.id === found.id))
}

// A hit's key, unique among those on the screen: its recording and its place there.
export const hitKey = (recordingId: number, index: number) => `${recordingId}-${index}`
// The key of a recording shown without hits, an option itself: unlike any hit's.
export const recordingKey = (recordingId: number) => `${recordingId}`

// The options of the results in their order: the hits, or a recording with none.
export function optionKeys(recordings: readonly PanelRecording[]): string[] {
  return recordings.flatMap(recording => recording.hits.length ? recording.hits.map(hit => hit.key) : [recording.key])
}

function hitSpeaker(hit: SearchHit, known: readonly Speaker[]) {
  if (hit.kind !== 'segment') return undefined
  if (hit.unassigned || !hit.speaker_id) return { kind: 'unassigned' as const, name: 'Unassigned' }
  const speaker = known.find(candidate => candidate.id === hit.speaker_id)
  if (!hit.speaker_name || !speaker?.name) return { kind: 'unknown' as const, name: 'Unknown speaker' }
  return { name: speaker.name, color: speakerColor(speaker.color_index), photo: speaker.photo_url }
}

// A recording of the answer as the panel shows it: dates and times written as the
// app writes them, speakers with their colour and photo.
export function panelRecording(recording: SearchRecording, known: readonly Speaker[]): PanelRecording {
  return {
    id: recording.recording_id,
    key: recordingKey(recording.recording_id),
    title: recording.title,
    date: formatDay(recording.created_at.slice(0, 10)),
    duration: formatDuration(recording.duration_sec),
    hitCount: recording.hit_count,
    hits: recording.hits.map((hit, index) => ({
      key: hitKey(recording.recording_id, index),
      kind: hit.kind,
      snippet: hit.snippet,
      highlights: hit.highlights,
      speaker: hitSpeaker(hit, known),
      time: hit.kind === 'segment' && hit.start !== null ? formatClock(hit.start) : undefined,
    })),
  }
}

// The hit the arrow keys go to: the first or the last from none, and no further
// than the ends.
export function moveActive(keys: readonly string[], active: string | null, by: 1 | -1): string | null {
  if (keys.length === 0) return null
  const at = active === null ? -1 : keys.indexOf(active)
  if (at === -1) return by > 0 ? keys[0] : keys[keys.length - 1]
  return keys[Math.max(0, Math.min(keys.length - 1, at + by))]
}

export interface SearchStatus {
  query: string
  // A speaker or a date is chosen: without words, the recordings they keep are shown.
  filtered: boolean
  pages: readonly SearchResponse[] | undefined
  pending: boolean
  error: unknown
  // The error is of a next page; the pages loaded stay.
  nextPageError: boolean
  hasNextPage: boolean
  fetchingNextPage: boolean
}

// What the panel shows: the hint under two characters, then the first answer, its
// refusal or its failure, then the recordings with what comes after them.
export function panelState(status: SearchStatus, known: readonly Speaker[]): SearchPanelState {
  if (status.query.trim().length < MIN_QUERY && !status.filtered) return { status: 'hint' }
  if (status.error && !status.nextPageError) {
    return status.error instanceof ApiError && status.error.status === 400 ? { status: 'refused', message: status.error.message } : { status: 'failed' }
  }
  if (!status.pages) return status.pending ? { status: 'loading' } : { status: 'hint' }
  const recordings = status.pages.flatMap(page => page.recordings.map(recording => panelRecording(recording, known)))
  if (recordings.length === 0) return { status: 'empty' }
  const more = status.fetchingNextPage ? 'loading' : status.nextPageError ? 'failed' : status.hasNextPage ? 'idle' : 'none'
  return { status: 'results', recordings, more }
}
