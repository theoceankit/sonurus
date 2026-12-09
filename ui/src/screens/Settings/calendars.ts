import type { Calendar } from '../../api/types'

// What a calendar is called in Settings: its own name, or the feed's, or this.
export function calendarName(calendar: Calendar): string {
  return calendar.name || 'Calendar'
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE

function updated(refreshedAt: string, now: Date): string {
  const at = new Date(refreshedAt)
  const ago = now.getTime() - at.getTime()
  if (ago < MINUTE) return 'Updated just now'
  if (ago < HOUR) return `Updated ${Math.floor(ago / MINUTE)} min ago`
  if (ago < 24 * HOUR) return `Updated ${Math.floor(ago / HOUR)} h ago`
  return `Updated ${at.toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}`
}

// Under the name: how many events are kept and when they were read. A failed refresh
// is said apart (the row's error), as the events of the one before stay.
export function calendarMeta(calendar: Calendar, now: Date): string[] {
  if (!calendar.refreshed_at) return ['Not updated yet']
  return [`${calendar.events} ${calendar.events === 1 ? 'event' : 'events'}`, updated(calendar.refreshed_at, now)]
}
