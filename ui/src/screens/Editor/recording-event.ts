import type { CalendarEvent, RecordingEventKey, TranscriptListItem } from '../../api/types'
import { addDays, localDay, type Day } from '../../components/Calendar/calendar-days'

// How far back a calendar keeps its events (CalendarService's window).
export const CACHE_DAYS = 60

type Times = { start: string; end: string }
type Span = { start: number; end: number }

const at = (iso: string) => Date.parse(iso)
const byStart = (a: Times, b: Times) => at(a.start) - at(b.start)

// A day of the computer, from its midnight to the next, for GET /calendars/events.
export function dayBounds(day: Day): { from: string; to: string } {
  const start = new Date(`${day}T00:00:00`)
  const next = new Date(`${addDays(day, 1)}T00:00:00`)
  return { from: start.toISOString(), to: next.toISOString() }
}

// The day of a recording as it is shown: the start of a live recording, else its date.
// Both are local times, so their first ten characters are the local day.
export function recordingDay(item: Pick<TranscriptListItem, 'started_at' | 'created_at'> | undefined): Day | null {
  const when = item?.started_at || item?.created_at
  return when ? when.slice(0, 10) : null
}

// When a live recording ran; an import has no such times.
export function recordingSpan(item: Pick<TranscriptListItem, 'started_at' | 'ended_at'> | undefined): Span | null {
  if (!item?.started_at || !item.ended_at) return null
  return { start: at(item.started_at), end: at(item.ended_at) }
}

const overlaps = (event: Times, span: Span) => at(event.start) < span.end && at(event.end) > span.start

// The events of a day for Link to event: those the recording overlaps first, then the
// rest, each part in order of start.
export function orderDayEvents<T extends Times>(events: readonly T[], span: Span | null): { overlapping: T[]; others: T[] } {
  const sorted = [...events].sort(byStart)
  if (!span) return { overlapping: [], others: sorted }
  return { overlapping: sorted.filter(e => overlaps(e, span)), others: sorted.filter(e => !overlaps(e, span)) }
}

// The event going on at now that started last: the meeting just joined.
export function currentEvent<T extends Times>(events: readonly T[], now: Date): T | null {
  const moment = now.getTime()
  const going = events.filter(e => at(e.start) <= moment && at(e.end) > moment)
  return going.sort(byStart).at(-1) ?? null
}

const pad = (value: number) => String(value).padStart(2, '0')
const dateOf = (date: Date) => `${date.getDate()} ${date.toLocaleDateString('en-US', { month: 'short' })} ${date.getFullYear()}`
const timeOf = (date: Date) => `${pad(date.getHours())}:${pad(date.getMinutes())}`

// When an event is, in the computer's time: "9 Dec 2026, 14:00–15:30".
export function formatEventTime(event: Times): string {
  const start = new Date(event.start)
  const end = new Date(event.end)
  if (localDay(start) === localDay(end)) return `${dateOf(start)}, ${timeOf(start)}–${timeOf(end)}`
  return `${dateOf(start)}, ${timeOf(start)} – ${dateOf(end)}, ${timeOf(end)}`
}

// A day whose events the calendars no longer keep.
export const beyondCache = (day: Day, today: Day) => day < addDays(today, -CACHE_DAYS)

export const eventKey = ({ calendar_id, uid, start }: CalendarEvent): RecordingEventKey => ({ calendar_id, uid, start })
