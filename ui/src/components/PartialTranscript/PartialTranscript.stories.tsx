import type { Meta, StoryObj } from '@storybook/react-vite'
import { PartialTranscript, type TextPiece } from './PartialTranscript'
import styles from './PartialTranscript.stories.module.css'

const meta: Meta<typeof PartialTranscript> = {
  title: 'Components/Partial transcript',
  component: PartialTranscript,
  decorators: [Story => <div className={styles.frame}><Story /></div>],
}
export default meta
type Story = StoryObj<typeof PartialTranscript>

const PIECES: TextPiece[] = [
  { start: 0.4, end: 27.9, text: "Okay, let's get started. Files over two hours took a long time to copy before the job even started, so we looked at that first. Right, and so far nobody has reported a crash after the release we shipped on Friday." },
  { start: 28.6, end: 57.2, text: 'That matches what I saw in the queue, although the second run was a lot faster than the first one, and I am not sure why yet. Let me check the numbers and get back to you by Friday.' },
  { start: 59.0, end: 86.5, text: 'One more thing from design: the editor and the settings page use different button styles, and we keep getting questions about which one is right.' },
]

// Text so far, more on its way: a turn a piece, the speaker not known yet.
export const Transcribing: Story = { args: { pieces: PIECES, pending: true } }
// Before the first piece: nothing yet, not even the line.
export const Empty: Story = { args: { pieces: [], pending: true } }
// Whisper is done; speakers are being identified.
export const Done: Story = { args: { pieces: PIECES } }
// A live recording fell behind and left a stretch out to keep up.
export const Skipped: Story = {
  args: { pieces: [PIECES[0], { start: 28.6, end: 100.6, text: '', skipped: true }, { ...PIECES[2], start: 101.0, end: 128.5 }], pending: true },
}
// The full pass under way after a live recording: its text, then the live text it has
// not reached yet, dimmed.
export const WithLiveText: Story = { args: { pieces: [PIECES[0]], tail: PIECES, pending: true } }
