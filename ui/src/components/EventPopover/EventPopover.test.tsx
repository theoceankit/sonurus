import * as Popover from '@radix-ui/react-popover'
import { fireEvent, render as renderBare, screen, within } from '@testing-library/react'
import type { ReactElement } from 'react'
import { expect, test, vi } from 'vitest'
import { OverlayProvider } from '../../OverlayProvider'
import type { RecordingEvent } from '../../api/types'
import { EventPopover } from './EventPopover'

// Names cut to fit show in tooltips, which need the provider of the app.
const render = (ui: ReactElement) => renderBare(ui, { wrapper: OverlayProvider })

const EVENT: RecordingEvent = {
  calendar_id: 'work', calendar_name: 'Work', uid: 'standup', title: 'Standup',
  start: new Date(2026, 11, 9, 14).toISOString(), end: new Date(2026, 11, 9, 14, 30).toISOString(),
  organizer: { name: 'Ann Lee', email: 'ann@example.com' },
  attendees: [{ name: 'Ann Lee', email: 'ann@example.com' }, { name: null, email: 'bob@example.com' }, { name: 'Cleo', email: null }],
}

const shown = (event = EVENT, handlers = { onChangeEvent: vi.fn(), onUnlink: vi.fn() }) => {
  render(
    <EventPopover event={event} open onOpenChange={() => {}} {...handlers}>
      <Popover.Trigger>Event</Popover.Trigger>
    </EventPopover>,
  )
  return { dialog: screen.getByRole('dialog', { name: 'Standup' }), ...handlers }
}

test('the title, the calendar and the time of the event', () => {
  const { dialog } = shown()
  expect(within(dialog).getByText('Standup')).toBeTruthy()
  expect(within(dialog).getByText('Work')).toBeTruthy()
  expect(within(dialog).getByText('9 Dec 2026, 14:00–14:30')).toBeTruthy()
})

test('the organizer and each participant, by name with the address, or by what there is', () => {
  const { dialog } = shown()
  const organizer = within(dialog).getByRole('group', { name: 'Organizer' })
  expect(organizer.textContent).toContain('Ann Lee')
  expect(organizer.textContent).toContain('ann@example.com')
  const people = within(within(dialog).getByRole('group', { name: 'Participants' })).getAllByRole('listitem')
  expect(people.map(p => p.textContent)).toEqual(['Ann Leeann@example.com', 'bob@example.com', 'Cleo'])
})

test('no organizer and no participants: neither part', () => {
  const { dialog } = shown({ ...EVENT, organizer: null, attendees: [] })
  expect(within(dialog).queryByRole('group', { name: 'Organizer' })).toBeNull()
  expect(within(dialog).queryByRole('group', { name: 'Participants' })).toBeNull()
})

test('Change event and Unlink', () => {
  const { dialog, onChangeEvent, onUnlink } = shown()
  fireEvent.click(within(dialog).getByRole('button', { name: 'Change event' }))
  expect(onChangeEvent).toHaveBeenCalledOnce()
  fireEvent.click(within(dialog).getByRole('button', { name: 'Unlink' }))
  expect(onUnlink).toHaveBeenCalledOnce()
})

test('the buttons stand at the right, Change event last', () => {
  const { dialog } = shown()
  const buttons = within(dialog).getAllByRole('button')
  expect(buttons.map(button => button.textContent)).toEqual(['Unlink', 'Change event'])
  expect(buttons[0].parentElement!.style.justifyContent).toBe('flex-end')
})
