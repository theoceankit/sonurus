import type { Meta, StoryObj } from '@storybook/react-vite'
import { StateMatrix } from '../../foundations/StateMatrix'
import type { SegmentTiming } from '../../media/playing-bar'
import { Paragraph } from './Paragraph'
import styles from './Paragraph.stories.module.css'

// A recording standing where a story wants it. Eight seconds, so that the bar is seen to move.
const at = (currentTime: number, paused: boolean): SegmentTiming => ({
  start: 0,
  end: 8,
  playback: {
    getState: () => ({ currentTime, duration: 8, paused, rate: 1, volume: 1, status: 'ready' }),
    subscribe: () => () => {},
    load: () => {},
    reload: () => {},
    toggle: () => {},
    seek: () => {},
    setRate: () => {},
    setVolume: () => {},
  },
})

const TEXT = 'Right. The queue work landed, and so far nobody has reported a crash.'
const FULL_LINES = 'That matches what I saw in the queue, although the second run was a lot faster than the first one, and I am not sure why yet.'

const meta: Meta<typeof Paragraph> = {
  component: Paragraph,
  args: { text: TEXT, color: 1 },
  decorators: [Story => <div className={styles.column}><Story /></div>],
}
export default meta

type Story = StoryObj<typeof Paragraph>

// Editing has its own story: its field takes the focus and would scroll the matrix.
const STATES = ['Default', 'Hover', 'Focus', 'Playing'] as const

export const Matrix: Story = {
  decorators: [Story => <div className={styles.matrix}><Story /></div>],
  render: () => (
    <StateMatrix
      wideCells
      states={STATES}
      rows={[{
        label: 'Paragraph',
        render: state => (
          <Paragraph
            text={TEXT}
            color={1}
            showActions={state === 'Hover'}
            playing={state === 'Playing'}
          />
        ),
      }]}
    />
  ),
}

export const Default: Story = {}
export const WithActions: Story = { args: { showActions: true } }
// The bar stands on the edge between two paragraphs and covers only the ends of their lines.
export const ActionsBetweenParagraphs: Story = {
  render: args => (
    <>
      <Paragraph {...args} text={FULL_LINES} />
      <Paragraph {...args} text={FULL_LINES} showActions />
    </>
  ),
}
export const Playing: Story = { args: { playing: true } }
export const PlayingUnknown: Story = { args: { playing: true, color: 6 } }
export const BarRunning: Story = { args: { playing: true, timing: at(0, false) } }
export const BarPaused: Story = { args: { playing: true, timing: at(3.2, true) } }
export const BarAtTheStart: Story = { args: { playing: true, timing: at(0, true) } }
export const BarAtTheEnd: Story = { args: { playing: true, timing: at(8, true) } }
// Where a search result led: marked for a moment.
export const Located: Story = { args: { 'data-located': '' } as Story['args'] }
export const Editing: Story = { args: { editing: true } }
export const WithoutChangeSpeaker: Story = { args: { showActions: true, onChangeSpeaker: undefined } }
// A recording in the transcription queue: it can be played and copied, not changed.
export const ReadOnly: Story = { args: { showActions: true, onEdit: undefined, onChangeSpeaker: undefined, onDelete: undefined } }
export const LongWord: Story = { args: { text: `A word that does not fit ${'x'.repeat(200)}` } }
// "The queue work landed" highlighted, and "nobody has reported a crash." with a comment.
const MARKS = [
  { id: 1, from: 7, to: 28, comment: false, last: true },
  { id: 2, from: 41, to: 70, comment: true, last: true },
]
export const Highlighted: Story = { args: { marks: MARKS } }
// The card of the second one is open.
export const HighlightOpen: Story = { args: { marks: MARKS, openMark: 2 } }
// A highlight that goes on into the next paragraph: no icon here.
export const HighlightGoesOn: Story = { args: { marks: [{ id: 3, from: 41, to: 70, comment: true, last: false }] } }
