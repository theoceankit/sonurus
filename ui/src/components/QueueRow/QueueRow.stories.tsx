import type { Meta, StoryObj } from '@storybook/react-vite'
import { StateMatrix } from '../../foundations/StateMatrix'
import { IconButton } from '../IconButton/IconButton'
import { Stack } from '../Stack/Stack'
import { QueueRow } from './QueueRow'
import styles from './QueueRow.stories.module.css'

const retry = <IconButton variant="ghost" size="xs" icon="retry" label="Retry" />
const more = <IconButton variant="ghost" size="xs" icon="more" label="More" />

const meta: Meta<typeof QueueRow> = {
  component: QueueRow,
  args: { title: 'Weekly product sync', status: 'waiting' },
  decorators: [Story => <div className={styles.column}><Story /></div>],
}
export default meta

type Story = StoryObj<typeof QueueRow>

const STATES = ['Default', 'Hover', 'Focus'] as const

const row = (label: string, props: Partial<Parameters<typeof QueueRow>[0]>) => ({
  label,
  render: () => <div className={styles.column}><QueueRow title="Weekly product sync" status="waiting" {...props} /></div>,
})

export const Matrix: Story = {
  decorators: [Story => <Story />],
  render: () => (
    <StateMatrix
      states={STATES}
      rows={[
        row('Running', { status: 'running', actions: more }),
        row('Waiting', { actions: more }),
        row('Paused', { paused: 'Paused', actions: more }),
        row('Failed', { status: 'failed', actions: <>{retry}{more}</> }),
        row('Failed Open', { status: 'failed', actions: <>{retry}{more}</>, current: true, selected: true }),
        row('Waiting Selected', { actions: more, selected: true }),
        row('Open Not Selected', { actions: more, current: true, selected: false }),
      ]}
    />
  ),
}

// The title glints now and then; with reduced motion it is plain.
export const Running: Story = { args: { status: 'running', actions: more } }
export const Waiting: Story = { args: { actions: more } }
export const Failed: Story = { args: { status: 'failed', actions: retry } }
// The open job, alone in the selection.
export const Open: Story = { args: { status: 'failed', actions: retry, current: true, selected: true } }
// One of several selected; the open job taken out of them keeps a lighter fill.
export const Selected: Story = { args: { actions: more, selected: true } }
export const OpenNotSelected: Story = { args: { actions: more, current: true, selected: false } }
// The title cut to fit shows whole in a tooltip on hover.
export const LongTitle: Story = {
  args: { status: 'failed', actions: retry, title: 'A title long enough that it has to be cut at the end of the row' },
}
// Paused with its title cut: the tooltip says the title, then why it stands.
export const PausedLongTitle: Story = {
  args: { paused: 'Paused while recording', actions: more, title: 'A title long enough that it has to be cut at the end of the row' },
}

// While a row is dragged: the dragged one is dimmed, the line shows where it lands.
export const Dragging: Story = {
  render: () => (
    <Stack gap="half" align="stretch">
      <QueueRow title="Weekly product sync" status="running" />
      <QueueRow title="Design review" status="waiting" drop="after" />
      <QueueRow title="Interview with Lena" status="waiting" />
      <QueueRow title="All-hands" status="waiting" dragging />
    </Stack>
  ),
}

// The upper half of a row is under the pointer: the line is above it.
export const DraggingAbove: Story = {
  render: () => (
    <Stack gap="half" align="stretch">
      <QueueRow title="Weekly product sync" status="running" />
      <QueueRow title="Design review" status="waiting" dragging />
      <QueueRow title="Interview with Lena" status="waiting" />
      <QueueRow title="All-hands" status="waiting" drop="before" />
    </Stack>
  ),
}
// The running job with about how long it has left; the time gives way to the buttons.
export const RunningWithTimeLeft: Story = { args: { status: 'running', actions: more, meta: '12 min' } }
