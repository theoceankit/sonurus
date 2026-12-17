import { fireEvent, render as renderBare, screen, within } from '@testing-library/react'
import type { ReactElement } from 'react'
import { expect, test, vi } from 'vitest'
import { OverlayProvider } from '../../OverlayProvider'
import type { Calendar, CalendarEvent } from '../../api/types'
import { EventPickerModal, type EventPickerModalProps } from './EventPickerModal'

// Names cut to fit show in tooltips, which need the provider of the app.
const render = (ui: ReactElement) => renderBare(ui, { wrapper: OverlayProvider })

const at = (h: number, m = 0) => new Date(2026, 11, 9, h, m).toISOString()
const event = (uid: string, start: string, end: string, calendar_id = 'work'): CalendarEvent => ({
  calendar_id, uid, title: uid, start, end, organizer: null, attendees: [],
})
const CALENDARS: Calendar[] = [
  { id: 'work', kind: 'url', name: 'Work', refreshed_at: null, error: null, events: 3 },
  { id: 'home', kind: 'file', name: '', refreshed_at: null, error: null, events: 1 },
]
const EVENTS = [
  event('Morning walk', at(8), at(9), 'home'),
  event('Design review', at(10), at(11)),
  event('Standup', at(9, 30), at(10)),
]

const shown = (props: Partial<EventPickerModalProps> = {}) => {
  const handlers = { onPick: vi.fn(), onDayChange: vi.fn(), onOpenSettings: vi.fn(), onOpenChange: vi.fn() }
  render(
    <EventPickerModal
      open day="2026-12-09" today="2026-12-09" firstDay={1} events={EVENTS} calendars={CALENDARS}
      span={{ start: Date.parse(at(9, 40)), end: Date.parse(at(10, 15)) }}
      {...handlers} {...props}
    />,
  )
  return { dialog: screen.getByRole('dialog'), ...handlers }
}

const rows = (dialog: HTMLElement) => within(dialog).queryAllByRole('button', { name: /^(Morning walk|Design review|Standup)/ }).map(b => b.textContent)

test('the events the recording overlaps first, then the rest of the day, each with its time and calendar', () => {
  const { dialog } = shown()
  expect(within(dialog).getByRole('heading', { name: 'Link to event' })).toBeTruthy()
  expect(rows(dialog)).toEqual([
    'Standup09:30–10:00Work', 'Design review10:00–11:00Work', 'Morning walk08:00–09:00Calendar',
  ])
  expect(within(dialog).getByText('During the recording')).toBeTruthy()
  expect(within(dialog).getByText('Other events')).toBeTruthy()
})

test('a recording without its times: the day in order of start, no parts', () => {
  const { dialog } = shown({ span: null })
  expect(rows(dialog)).toEqual(['Morning walk08:00–09:00Calendar', 'Standup09:30–10:00Work', 'Design review10:00–11:00Work'])
  expect(within(dialog).queryByText('During the recording')).toBeNull()
})

test('a click links the event', () => {
  const { dialog, onPick } = shown()
  fireEvent.click(within(dialog).getByRole('button', { name: /^Standup/ }))
  expect(onPick).toHaveBeenCalledWith(EVENTS[2])
})

test('the event linked now is marked and not offered again', () => {
  const { dialog } = shown({ linked: { calendar_id: 'work', uid: 'Standup', start: at(9, 30) }, changing: true })
  expect(within(dialog).getByRole('heading', { name: 'Change event' })).toBeTruthy()
  const linked = within(dialog).getByRole('button', { name: /^Standup/ }) as HTMLButtonElement
  expect(linked.disabled).toBe(true)
  expect(linked.textContent).toContain('Linked')
})

test('the arrows go to the day before and after', () => {
  const { dialog, onDayChange } = shown()
  fireEvent.click(within(dialog).getByRole('button', { name: 'Previous day' }))
  expect(onDayChange).toHaveBeenLastCalledWith('2026-12-08')
  fireEvent.click(within(dialog).getByRole('button', { name: 'Next day' }))
  expect(onDayChange).toHaveBeenLastCalledWith('2026-12-10')
})

test('the day opens a calendar to pick another', () => {
  const { dialog, onDayChange } = shown()
  fireEvent.click(within(dialog).getByRole('button', { name: 'Choose a day' }))
  fireEvent.click(within(dialog).getByRole('button', { name: /(^|\s)3 December 2026/ }))
  expect(onDayChange).toHaveBeenLastCalledWith('2026-12-03')
})

test('no calendars: a way to Settings', () => {
  const { dialog, onOpenSettings } = shown({ calendars: [], events: [] })
  expect(within(dialog).getByText('No calendars')).toBeTruthy()
  fireEvent.click(within(dialog).getByRole('button', { name: 'Open settings' }))
  expect(onOpenSettings).toHaveBeenCalledOnce()
})

test('a day without events, and one older than the calendars keep', () => {
  shown({ events: [] })
  expect(screen.getByText('No events on this day')).toBeTruthy()
})

test('a day older than the calendars keep says so', () => {
  shown({ day: '2026-09-01', events: [] })
  expect(screen.getByText('Calendars keep the events of the last 60 days')).toBeTruthy()
})

test('while the events load', () => {
  shown({ events: undefined })
  expect(screen.getByText('Loading events…')).toBeTruthy()
})

test('why a link failed', () => {
  shown({ error: 'The event is not in the calendars any more' })
  expect(screen.getByRole('alert').textContent).toBe('The event is not in the calendars any more')
})

test('closed while a day was being chosen, it opens again on the list', async () => {
  const props = {
    day: '2026-12-09', today: '2026-12-09', firstDay: 1 as const, events: EVENTS, calendars: CALENDARS, span: null,
    onPick: () => {}, onDayChange: () => {}, onOpenSettings: () => {}, onOpenChange: () => {},
  }
  const { rerender } = render(<EventPickerModal open {...props} />)
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Choose a day' }))
  expect(within(screen.getByRole('dialog')).queryByRole('button', { name: /^Standup/ })).toBeNull()
  rerender(<EventPickerModal open={false} {...props} />)
  rerender(<EventPickerModal open {...props} />)
  expect(within(await screen.findByRole('dialog')).getByRole('button', { name: /^Standup/ })).toBeTruthy()
})
