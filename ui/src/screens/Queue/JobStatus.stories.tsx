import type { Meta, StoryObj } from '@storybook/react-vite'
import { JobStatus } from './JobStatus'
import styles from './QueueJobView.stories.module.css'

// Under the header of a recording with a job, a new file or one transcribed again:
// the status and its one action on the same line.
const meta: Meta<typeof JobStatus> = {
  title: 'Screens/Queue/Job status',
  component: JobStatus,
  parameters: { layout: 'fullscreen' },
  args: { onQueueToggle: () => {}, onRetry: () => {} },
  decorators: [Story => <div className={styles.strip}><Story /></div>],
}
export default meta
type Story = StoryObj<typeof JobStatus>

export const Waiting: Story = { args: { status: 'waiting', statusText: 'Waiting to be transcribed again' } }
export const Paused: Story = { args: { status: 'waiting', statusText: 'Waiting to be transcribed again, transcription paused', paused: true } }
export const Running: Story = { args: { status: 'running', statusText: 'Identifying speakers…', elapsed: '24s' } }
export const Failed: Story = {
  args: {
    status: 'failed',
    statusText: 'Not enough video memory',
    advice: 'Close apps that use the graphics card, such as games, then retry. Or turn off the GPU in Settings.',
    error: 'CUDA out of memory. Tried to allocate 2.00 GiB.',
  },
}
export const FailedLogOpen: Story = { args: { ...Failed.args, initialLogOpen: true } }
export const Retrying: Story = { args: { ...Failed.args, retrying: true } }
