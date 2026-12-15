import type { Meta, StoryObj } from '@storybook/react-vite'
import type { Calendar, CalendarEvent } from '../../api/types'
import { EventPickerModal } from './EventPickerModal'

const at = (h: number, m = 0) => new Date(2026, 9, 5, h, m).toISOString()
const event = (uid: string, start: string, end: string, calendar_id = 'work'): CalendarEvent => ({
  calendar_id, uid, title: uid, start, end, organizer: null, attendees: [],
})
const CALENDARS: Calendar[] = [
  { id: 'work', kind: 'url', name: 'Work', refreshed_at: null, error: null, events: 4 },
  { id: 'home', kind: 'file', name: 'Family', refreshed_at: null, error: null, events: 1 },
]
const EVENTS = [
  event('School run', at(8), at(8, 45), 'home'),
  event('Standup', at(9, 30), at(9, 45)),
  event('Weekly product sync', at(14), at(14, 45)),
  event('Design review', at(14, 30), at(15, 30)),
  event('One-on-one with Mark', at(17), at(17, 30)),
]

const meta: Meta<typeof EventPickerModal> = {
  component: EventPickerModal,
  args: {
    open: true, preview: true, day: '2026-10-05', today: '2026-10-05', firstDay: 1, events: EVENTS, calendars: CALENDARS,
    span: { start: Date.parse(at(14, 5)), end: Date.parse(at(14, 50)) },
    onOpenChange: () => {}, onDayChange: () => {}, onPick: () => {}, onOpenSettings: () => {},
  },
}
export default meta

type Story = StoryObj<typeof EventPickerModal>

// A live recording: the events it overlaps on top.
export const Default: Story = {}
// An import: no times, the day in order.
export const Import: Story = { args: { span: null } }
// Change event: the one linked now is marked.
export const ChangeEvent: Story = { args: { changing: true, linked: { calendar_id: 'work', uid: 'Weekly product sync', start: at(14) } } }
// A link being made.
export const Picking: Story = { args: { picking: true } }
// The event left the cache between the list and the click.
export const Failed: Story = { args: { error: 'The event is not in the calendars any more' } }
export const Loading: Story = { args: { events: undefined } }
export const NoEvents: Story = { args: { events: [] } }
// A day before the 60 days the calendars keep.
export const BeyondCache: Story = { args: { day: '2026-07-01', events: [] } }
export const NoCalendars: Story = { args: { calendars: [], events: [] } }
// The window over the screen, as the app opens it.
export const Open: Story = { args: { preview: false } }
