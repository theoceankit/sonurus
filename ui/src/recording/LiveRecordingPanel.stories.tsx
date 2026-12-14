import type { Meta, StoryObj } from '@storybook/react-vite'
import styles from '../screens/Queue/QueueJobView.stories.module.css'
import { LiveRecordingView } from './LiveRecordingPanel'

// The page of the recording in progress. In the app: Start in New recording, or a
// click on the Recording row of the sidebar or on its time in the title bar.
const meta: Meta<typeof LiveRecordingView> = {
  title: 'Screens/Recording/Recording page',
  component: LiveRecordingView,
  parameters: { layout: 'fullscreen' },
  decorators: [Story => <div className={styles.frame}><Story /></div>],
  args: { title: '8 Dec 10:30 Meeting', phase: 'live', date: '8 Dec 2026, 10:30', elapsed: '4:12', live: { state: 'on', error: null }, text: [] },
}
export default meta
type Story = StoryObj<typeof LiveRecordingView>

const TEXT = [
  { start: 0.6, end: 4.2, text: "Okay, let's get started." },
  { start: 4.9, end: 10.4, text: 'Files over two hours took a long time to copy before the job even started.' },
  { start: 11.2, end: 15.0, text: 'So we looked at that first.' },
]

// The light pass makes text as people speak.
export const Listening: Story = { args: { text: TEXT } }
// Before the first phrase: only the status.
export const NoTextYet: Story = {}
// Its model is loading.
export const GettingReady: Story = { args: { live: { state: 'starting', error: null }, elapsed: '0:02' } }
// It fell behind and skipped a stretch to keep up.
export const Skipped: Story = { args: { text: [TEXT[0], { start: 4.2, end: 76.4, text: '', skipped: true }, { ...TEXT[2], start: 77.0, end: 80.5 }] } }
// Live text off in Settings.
export const Off: Story = { args: { live: null } }
export const ModelMissing: Story = { args: { live: { state: 'model_missing', error: null } } }
export const Failed: Story = { args: { text: TEXT, live: { state: 'failed', error: 'Live transcription stopped: it ended unexpectedly' } } }
export const Stopping: Story = { args: { text: TEXT, phase: 'stopping' } }
// Starting on macOS for a while: the system's prompt for the microphone waits for an answer.
export const AnswerThePrompt: Story = { args: { phase: 'starting', live: null, elapsed: null, micPrompt: true } }
