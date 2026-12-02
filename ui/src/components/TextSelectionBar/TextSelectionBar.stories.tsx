import type { Meta, StoryObj } from '@storybook/react-vite'
import { TextSelectionBar } from './TextSelectionBar'

const meta: Meta<typeof TextSelectionBar> = {
  component: TextSelectionBar,
  args: { onCopy: () => {} },
}
export default meta

type Story = StoryObj<typeof TextSelectionBar>

const highlight = { touches: false, onHighlight: () => {}, onRemove: () => {}, onComment: () => {} }

// Without a note and without highlights.
export const CopyOnly: Story = {}
// With the note: the quote goes to the cursor in it.
export const WithQuote: Story = { args: { onQuote: () => {} } }
// The words selected are not highlighted yet.
export const Highlight: Story = { args: { onQuote: () => {}, highlight } }
// Some of them are: Remove highlight takes the words out.
export const OverAHighlight: Story = { args: { onQuote: () => {}, highlight: { ...highlight, touches: true } } }
// The recording is in the queue.
export const InTheQueue: Story = { args: { onQuote: () => {}, highlight: { ...highlight, disabled: true } } }
