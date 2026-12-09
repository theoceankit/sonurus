import * as Popover from '@radix-ui/react-popover'
import type { Meta, StoryObj } from '@storybook/react-vite'
import type { RecordingEvent } from '../../api/types'
import { Button } from '../Button/Button'
import { EventPopover } from './EventPopover'

const meta: Meta<typeof EventPopover> = { component: EventPopover }
export default meta

type Story = StoryObj<typeof EventPopover>

const EVENT: RecordingEvent = {
  calendar_id: 'work', calendar_name: 'Work', uid: 'sync', title: 'Weekly product sync',
  start: new Date(2026, 9, 5, 14).toISOString(), end: new Date(2026, 9, 5, 14, 45).toISOString(),
  organizer: { name: 'Anna Kim', email: 'anna@example.com' },
  attendees: [
    { name: 'Anna Kim', email: 'anna@example.com' },
    { name: 'Mark Novak', email: 'mark@example.com' },
    { name: null, email: 'guest@partner.org' },
  ],
}

const PEOPLE = ['Iris', 'Jonas', 'Kai', 'Lena', 'Milo', 'Nora', 'Oskar', 'Pia', 'Quinn', 'Rosa', 'Sven', 'Tara']

function Shown({ event }: { event: RecordingEvent }) {
  return (
    <div style={{ height: 420 }}>
      <EventPopover event={event} open onChangeEvent={() => {}} onUnlink={() => {}}>
        <Popover.Trigger asChild><Button size="small">{event.title}</Button></Popover.Trigger>
      </EventPopover>
    </div>
  )
}

// An event with its organizer and participants.
export const Default: Story = { render: () => <Shown event={EVENT} /> }
// A calendar that gives no organizer and no participants, as a published Outlook calendar may.
export const WithoutPeople: Story = { render: () => <Shown event={{ ...EVENT, organizer: null, attendees: [] }} /> }
// Many participants: the list scrolls.
export const ManyParticipants: Story = {
  render: () => <Shown event={{ ...EVENT, attendees: PEOPLE.map(name => ({ name, email: `${name.toLowerCase()}@example.com` })) }} />,
}
// An event that goes past midnight, with a long title.
export const OverMidnight: Story = {
  render: () => (
    <Shown event={{ ...EVENT, title: 'Release night with the support team and the on-call engineers', start: new Date(2026, 9, 5, 23).toISOString(), end: new Date(2026, 9, 6, 1).toISOString() }} />
  ),
}
