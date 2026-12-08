import type { Meta, StoryObj } from '@storybook/react-vite'
import { StateMatrix } from '../../foundations/StateMatrix'
import { QueueStatus } from './QueueStatus'

const noop = () => {}

const meta: Meta<typeof QueueStatus> = {
  component: QueueStatus,
  args: { state: 'running', count: 5, hint: 'Transcribing "Weekly product sync", 4 waiting', onOpen: noop, onToggle: noop },
}
export default meta

type Story = StoryObj<typeof QueueStatus>

const STATES = ['Default', 'Hover', 'Focus'] as const
const row = (label: string, args: Partial<Parameters<typeof QueueStatus>[0]>) => ({
  label,
  render: () => <QueueStatus {...meta.args as Parameters<typeof QueueStatus>[0]} {...args} />,
})

export const Matrix: Story = {
  render: () => (
    <StateMatrix
      states={STATES}
      rows={[
        row('Transcribing', {}),
        row('Transcribing, some failed', { count: 7, hasFailed: true }),
        row('Paused', { state: 'paused', hint: 'Transcription paused, 5 waiting' }),
        row('Paused, some failed', { state: 'paused', hasFailed: true, hint: 'Transcription paused, 3 waiting, 2 failed' }),
        row('One failed', { state: 'failed', count: 1, hint: '1 failed' }),
        row('Only failed', { state: 'failed', count: 2, hint: '2 failed' }),
      ]}
    />
  ),
}

// The word glints as the running job's row does; Pause queue at the end.
export const Transcribing: Story = {}
export const OneJob: Story = { args: { count: 1, hint: 'Transcribing "Weekly product sync"' } }
// A red dot while other jobs still run.
export const TranscribingSomeFailed: Story = { args: { count: 7, hasFailed: true, hint: 'Transcribing "Weekly product sync", 3 waiting, 3 failed' } }
// Paused by the user, or waiting to be started by hand: Resume queue at the end.
export const Paused: Story = { args: { state: 'paused', hint: 'Transcription paused, 5 waiting' } }
export const PausedSomeFailed: Story = { args: { state: 'paused', hasFailed: true, hint: 'Transcription paused, 3 waiting, 2 failed' } }
// Nothing left to run: no button, the plate opens the queue.
export const OnlyFailed: Story = { args: { state: 'failed', count: 2, hint: '2 failed' } }
export const OneFailed: Story = { args: { state: 'failed', count: 1, hint: '1 failed' } }
