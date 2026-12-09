import { describe, expect, test } from 'vitest'
import type { CalendarEvent } from '../../api/types'
import { beyondCache, currentEvent, dayBounds, eventKey, formatEventTime, orderDayEvents, recordingDay, recordingSpan } from './recording-event'

const local = (y: number, m: number, d: number, h: number, min = 0) => new Date(y, m - 1, d, h, min).toISOString()
const event = (uid: string, start: string, end: string, changes: Partial<CalendarEvent> = {}): CalendarEvent => ({
  calendar_id: 'work', uid, title: uid, start, end, organizer: null, attendees: [], ...changes,
})

describe('dayBounds', () => {
  test('from the local midnight of the day to the next one', () => {
    const { from, to } = dayBounds('2026-12-09')
    expect(new Date(from).getTime()).toBe(new Date(2026, 11, 9).getTime())
    expect(new Date(to).getTime()).toBe(new Date(2026, 11, 10).getTime())
  })
})

describe('recordingDay', () => {
  test('the day of the start of a live recording, else of the date shown', () => {
    expect(recordingDay({ started_at: '2026-12-09T23:30:00+01:00', created_at: '2026-12-09T23:30:00+01:00' })).toBe('2026-12-09')
    expect(recordingDay({ started_at: null, created_at: '2026-11-02T10:00:00.123' })).toBe('2026-11-02')
    expect(recordingDay(undefined)).toBeNull()
  })
})

describe('recordingSpan', () => {
  test('only a recording with both its start and end', () => {
    expect(recordingSpan({ started_at: '2026-12-09T10:00:00+01:00', ended_at: '2026-12-09T10:30:00+01:00' }))
      .toEqual({ start: Date.parse('2026-12-09T09:00:00Z'), end: Date.parse('2026-12-09T09:30:00Z') })
    expect(recordingSpan({ started_at: null, ended_at: null })).toBeNull()
    expect(recordingSpan(undefined)).toBeNull()
  })
})

describe('orderDayEvents', () => {
  const morning = event('morning', '2026-12-09T08:00:00+00:00', '2026-12-09T09:00:00+00:00')
  const standup = event('standup', '2026-12-09T09:30:00+00:00', '2026-12-09T10:00:00+00:00')
  const review = event('review', '2026-12-09T09:50:00+00:00', '2026-12-09T11:00:00+00:00')
  const touching = event('touching', '2026-12-09T10:15:00+00:00', '2026-12-09T12:00:00+00:00')

  test('the events that overlap the recording come first, each part by start', () => {
    const span = { start: Date.parse('2026-12-09T09:40:00Z'), end: Date.parse('2026-12-09T10:15:00Z') }
    expect(orderDayEvents([touching, review, morning, standup], span)).toEqual({ overlapping: [standup, review], others: [morning, touching] })
  })

  test('without the times of the recording, all by start', () => {
    expect(orderDayEvents([review, morning, standup], null)).toEqual({ overlapping: [], others: [morning, standup, review] })
  })
})

describe('currentEvent', () => {
  const now = new Date('2026-12-09T10:00:00Z')
  test('the event going on now that started last', () => {
    const long = event('long', '2026-12-09T08:00:00+00:00', '2026-12-09T12:00:00+00:00')
    const call = event('call', '2026-12-09T09:55:00+00:00', '2026-12-09T10:30:00+00:00')
    const later = event('later', '2026-12-09T10:05:00+00:00', '2026-12-09T10:30:00+00:00')
    expect(currentEvent([call, long, later], now)).toBe(call)
  })

  test('none that ended as now came, or none at all', () => {
    expect(currentEvent([event('done', '2026-12-09T09:00:00+00:00', '2026-12-09T10:00:00+00:00')], now)).toBeNull()
    expect(currentEvent([], now)).toBeNull()
  })
})

describe('formatEventTime', () => {
  test('one day: its date, then the times', () => {
    expect(formatEventTime({ start: local(2026, 12, 9, 14), end: local(2026, 12, 9, 15, 30) })).toBe('9 Dec 2026, 14:00–15:30')
  })

  test('over midnight: both dates', () => {
    expect(formatEventTime({ start: local(2026, 12, 9, 23), end: local(2026, 12, 10, 1) })).toBe('9 Dec 2026, 23:00 – 10 Dec 2026, 01:00')
  })
})

test('beyondCache: older than the 60 days a calendar keeps', () => {
  expect(beyondCache('2026-10-10', '2026-12-09')).toBe(false)
  expect(beyondCache('2026-10-09', '2026-12-09')).toBe(true)
})

test('eventKey: what PUT /transcripts/{id}/event names an event by', () => {
  expect(eventKey(event('a', '2026-12-09T08:00:00+00:00', '2026-12-09T09:00:00+00:00'))).toEqual({ calendar_id: 'work', uid: 'a', start: '2026-12-09T08:00:00+00:00' })
})
