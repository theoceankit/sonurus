import { expect, test } from 'vitest'
import type { Calendar } from '../../api/types'
import { calendarMeta, calendarName } from './calendars'

const NOW = new Date('2026-12-09T12:00:00Z')
const calendar = (change: Partial<Calendar> = {}): Calendar => ({
  id: 'c1', kind: 'url', name: 'Work', refreshed_at: '2026-12-09T11:55:00+00:00', error: null, events: 41, ...change,
})

test('a calendar without a name of its own is Calendar', () => {
  expect(calendarName(calendar())).toBe('Work')
  expect(calendarName(calendar({ name: '' }))).toBe('Calendar')
})

test('how many events and when it was updated', () => {
  expect(calendarMeta(calendar(), NOW)).toEqual(['41 events', 'Updated 5 min ago'])
  expect(calendarMeta(calendar({ events: 1 }), NOW)).toEqual(['1 event', 'Updated 5 min ago'])
})

test('updated a moment ago, hours ago, days ago', () => {
  expect(calendarMeta(calendar({ refreshed_at: '2026-12-09T11:59:40+00:00' }), NOW)[1]).toBe('Updated just now')
  // A clock a little behind the backend's.
  expect(calendarMeta(calendar({ refreshed_at: '2026-12-09T12:00:20+00:00' }), NOW)[1]).toBe('Updated just now')
  expect(calendarMeta(calendar({ refreshed_at: '2026-12-09T09:00:00+00:00' }), NOW)[1]).toBe('Updated 3 h ago')
  expect(calendarMeta(calendar({ refreshed_at: '2026-12-01T09:00:00+00:00' }), NOW)[1]).toBe('Updated 1 December')
})

test('a calendar never read yet', () => {
  expect(calendarMeta(calendar({ refreshed_at: null, events: 0 }), NOW)).toEqual(['Not updated yet'])
})
