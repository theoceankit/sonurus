import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'
import { ApiProvider } from '../../api/ApiProvider'
import { createFixtureClient, type FixtureClient } from '../../api/fixtures/fixture-client'
import { WEEKLY_SYNC_ID } from '../../api/fixtures/data'
import type { Calendar, CalendarEvent } from '../../api/types'
import { dismissAllToasts } from '../../components/Toast/toast-store'
import { OverlayProvider } from '../../OverlayProvider'
import { EditorScreen } from './EditorScreen'

afterEach(() => dismissAllToasts())

// The weekly sync is dated 4 Oct 2026, 02:33, an import: no times of its own.
const at = (day: number, h: number, m = 0) => new Date(2026, 9, day, h, m).toISOString()
const event = (uid: string, start: string, end: string, changes: Partial<CalendarEvent> = {}): CalendarEvent => ({
  calendar_id: 'work', uid, title: uid, start, end, organizer: null, attendees: [], ...changes,
})
const CALENDARS: Calendar[] = [{ id: 'work', kind: 'url', name: 'Work', refreshed_at: null, error: null, events: 3 }]
const SYNC = event('Weekly product sync', at(4, 2), at(4, 3), { attendees: [{ name: 'Anna', email: 'anna@example.com' }] })
const REVIEW = event('Design review', at(4, 9), at(4, 10))
const NEXT_DAY = event('Planning', at(5, 9), at(5, 10))

function setup(client: FixtureClient = createFixtureClient({ calendars: CALENDARS, calendarEvents: [SYNC, REVIEW, NEXT_DAY] })) {
  render(
    <ApiProvider client={client}>
      <OverlayProvider><EditorScreen initialSelectedId={WEEKLY_SYNC_ID} /></OverlayProvider>
    </ApiProvider>,
  )
  return client
}

const header = async () => (await screen.findByRole('heading', { level: 1, name: 'Weekly product sync' })).closest('header')!
const picker = () => screen.findByRole('dialog', { name: /Link to event|Change event/ })

test('Link to event lists the day of the recording and links the event picked', async () => {
  const client = setup()
  fireEvent.click(within(await header()).getByRole('button', { name: 'Link to event' }))
  const dialog = await picker()
  await within(dialog).findByRole('button', { name: /^Weekly product sync/ })
  expect(within(dialog).queryByRole('button', { name: /^Planning/ })).toBeNull()

  fireEvent.click(within(dialog).getByRole('button', { name: /^Weekly product sync/ }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Link to event' })).toBeNull())
  const linked = await within(await header()).findByRole('button', { name: 'Event: Weekly product sync' })
  expect((await client.getTranscript(WEEKLY_SYNC_ID)).event?.uid).toBe('Weekly product sync')
  // The title of the recording stays its own.
  expect((await client.listTranscripts()).find(t => t.id === WEEKLY_SYNC_ID)?.title).toBe('Weekly product sync')
  // The row in the sidebar has the mark of the event.
  expect(await screen.findByRole('img', { name: 'Event: Weekly product sync' })).toBeTruthy()

  fireEvent.click(linked)
  const popover = await screen.findByRole('dialog', { name: 'Weekly product sync' })
  expect(within(popover).getByText('Anna')).toBeTruthy()
})

test('another day through the arrows', async () => {
  setup()
  fireEvent.click(within(await header()).getByRole('button', { name: 'Link to event' }))
  const dialog = await picker()
  await within(dialog).findByRole('button', { name: /^Design review/ })
  fireEvent.click(within(dialog).getByRole('button', { name: 'Next day' }))
  await within(dialog).findByRole('button', { name: /^Planning/ })
  expect(within(dialog).queryByRole('button', { name: /^Design review/ })).toBeNull()
})

test('Change event replaces the event, Unlink removes it', async () => {
  const client = createFixtureClient({ calendars: CALENDARS, calendarEvents: [SYNC, REVIEW, NEXT_DAY] })
  await client.linkEvent(WEEKLY_SYNC_ID, { calendar_id: 'work', uid: SYNC.uid, start: SYNC.start })
  setup(client)
  fireEvent.click(await within(await header()).findByRole('button', { name: 'Event: Weekly product sync' }))
  fireEvent.click(within(await screen.findByRole('dialog', { name: 'Weekly product sync' })).getByRole('button', { name: 'Change event' }))
  const dialog = await screen.findByRole('dialog', { name: 'Change event' })
  fireEvent.click(await within(dialog).findByRole('button', { name: /^Design review/ }))
  const changed = await within(await header()).findByRole('button', { name: 'Event: Design review' })
  expect((await client.getTranscript(WEEKLY_SYNC_ID)).event?.uid).toBe('Design review')

  fireEvent.click(changed)
  fireEvent.click(within(await screen.findByRole('dialog', { name: 'Design review' })).getByRole('button', { name: 'Unlink' }))
  await within(await header()).findByRole('button', { name: 'Link to event' })
  expect((await client.getTranscript(WEEKLY_SYNC_ID)).event).toBeNull()
})

test('an event that left the cache meanwhile: why, and the list as it is now', async () => {
  const client = setup()
  fireEvent.click(within(await header()).getByRole('button', { name: 'Link to event' }))
  const dialog = await picker()
  const review = await within(dialog).findByRole('button', { name: /^Design review/ })
  client.setCalendarEvents([SYNC, NEXT_DAY])
  fireEvent.click(review)
  expect((await within(dialog).findByRole('alert')).textContent).toBe('The event is not in the calendars any more')
  await waitFor(() => expect(within(dialog).queryByRole('button', { name: /^Design review/ })).toBeNull())
})

test('without calendars, Link to event leads to Settings', async () => {
  setup(createFixtureClient())
  fireEvent.click(within(await header()).getByRole('button', { name: 'Link to event' }))
  const dialog = await picker()
  expect(within(dialog).getByText('No calendars')).toBeTruthy()
})
