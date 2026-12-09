import type { Meta, StoryObj } from '@storybook/react-vite'
import { CalendarRow } from './CalendarRow'

const noop = () => {}

const meta: Meta<typeof CalendarRow> = {
  component: CalendarRow,
  args: {
    name: 'Work',
    kind: 'url',
    meta: ['41 events', 'Updated 5 min ago'],
    onRefresh: noop,
    onRename: noop,
    onReplaceFile: noop,
    onRemove: noop,
  },
  decorators: [Story => <div style={{ width: 500 }}><Story /></div>],
}
export default meta

type Story = StoryObj<typeof CalendarRow>

export const Updated: Story = {}
// Added, its first feed not read yet.
export const NotUpdatedYet: Story = { args: { name: 'Calendar', meta: ['Not updated yet'] } }
export const Refreshing: Story = { args: { refreshing: true } }
// The last refresh failed: the events of the one before stay.
export const Failed: Story = { args: { error: 'Could not connect' } }
export const FailedNeverRead: Story = { args: { meta: ['Not updated yet'], error: 'HTTP 404' } }
export const FromAFile: Story = { args: { kind: 'file', name: 'Conference', meta: ['12 events', 'Updated 2 h ago'] } }
export const FileMissing: Story = { args: { kind: 'file', name: 'Conference', meta: ['12 events', 'Updated 1 December'], error: 'The file of the calendar is missing, add it again' } }
export const LongName: Story = { args: { name: 'Team calendar of the platform group, shared with every office' } }
