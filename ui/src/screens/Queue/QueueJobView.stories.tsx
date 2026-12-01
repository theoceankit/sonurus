import type { Meta, StoryObj } from '@storybook/react-vite'
import { QueueJobView } from './QueueJobView'
import styles from './QueueJobView.stories.module.css'

// The centre for a job picked in the queue. In the app: Screens/Editor, With queue,
// then a click on a row.
const meta: Meta<typeof QueueJobView> = {
  title: 'Screens/Queue/Job view',
  component: QueueJobView,
  parameters: { layout: 'fullscreen' },
  decorators: [Story => <div className={styles.frame}><Story /></div>],
}
export default meta
type Story = StoryObj<typeof QueueJobView>

const ERROR = `Failed to load audio: invalid data found when processing input
  [mp3 @ 0x5581] Format mp3 detected only with low score of 1, misdetection possible!
  [mp3 @ 0x5581] Failed to find two consecutive MPEG audio frames.
  /data/recordings/sonorus-import-4.mp3: Invalid data found when processing input`

export const Failed: Story = { args: { title: 'Old customer call', status: 'failed', statusText: 'Transcription failed', error: ERROR } }
export const ModelMissing: Story = {
  args: {
    title: 'Portuguese podcast',
    status: 'failed',
    statusText: 'Alignment model for "Portuguese" is not installed',
    error: 'Alignment model for language "pt" is not installed. Download it in Settings.',
  },
}
export const LanguageNotSupported: Story = {
  args: {
    title: 'Planning call',
    status: 'failed',
    statusText: 'No alignment model for "Bulgarian"',
    error: 'Language "bg" has no alignment model and cannot be transcribed. If it was detected wrongly, choose the recording\'s language in Transcription settings.',
  },
}
export const AudioUnreadable: Story = {
  args: {
    title: 'Old customer call',
    status: 'failed',
    statusText: 'The file could not be read',
    advice: 'It may be damaged or not an audio file. Delete the job and import the file again.',
    error: '/data/recordings/sonorus-import-4.mp3: Invalid data found when processing input',
  },
}
export const OutOfVideoMemory: Story = {
  args: {
    title: 'Board meeting',
    status: 'failed',
    statusText: 'Not enough video memory',
    advice: 'Close apps that use the graphics card, such as games, then retry. Or turn off the GPU in Settings.',
    error: 'CUDA out of memory. Tried to allocate 2.00 GiB. GPU 0 has a total capacity of 7.66 GiB of which 412.00 MiB is free.',
  },
}
export const OutOfMemory: Story = {
  args: {
    title: 'Board meeting',
    status: 'failed',
    statusText: 'Not enough memory',
    advice: 'Close other apps, then retry.',
    error: 'Unable to allocate 3.20 GiB for an array with shape (430000000,) and data type float64',
  },
}
export const ModelNotAvailable: Story = {
  args: {
    title: 'Weekly sync',
    status: 'failed',
    statusText: 'Whisper model "large-v0" is not available',
    advice: 'Choose another model in Transcription settings.',
    error: 'Whisper model "large-v0" is not available. Choose another model in Transcription settings.',
  },
}
export const LogOpen: Story = { args: { ...Failed.args, initialLogOpen: true } }
export const LongLogOpen: Story = { args: { ...Failed.args, initialLogOpen: true, error: Array.from({ length: 60 }, (_, i) => `line ${i + 1}: ${ERROR.split('\n')[1]}`).join('\n') } }
export const Retrying: Story = { args: { ...Failed.args, retrying: true } }
export const Waiting: Story = { args: { title: 'Design review', status: 'waiting', statusText: 'Waiting in the queue' } }
export const WaitingPaused: Story = { args: { title: 'Design review', status: 'waiting', statusText: 'Waiting, queue paused' } }
// The status glints now and then, as the row's title does.
export const Running: Story = { args: { title: 'Weekly product sync', status: 'running', statusText: 'Transcribing audio…' } }
