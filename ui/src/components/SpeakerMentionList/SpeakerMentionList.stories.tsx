import type { Meta, StoryObj } from '@storybook/react-vite'
import { SPEAKERS } from '../SearchPanel/search-stories-data'
import { SpeakerMentionList } from './SpeakerMentionList'
import styles from '../SearchHit/SearchHit.stories.module.css'

const meta: Meta<typeof SpeakerMentionList> = {
  component: SpeakerMentionList,
  args: { id: 'mentions', speakers: SPEAKERS, onSelect: () => {} },
  decorators: [Story => <div className={styles.column}><Story /></div>],
}
export default meta

type Story = StoryObj<typeof SpeakerMentionList>

// Just @: every named speaker.
export const Everyone: Story = {}
// Under the arrow keys or the pointer.
export const Active: Story = { args: { activeId: 'lena' } }
// @an: those with a word of the name or the handle starting so.
export const Narrowed: Story = { args: { speakers: SPEAKERS.filter(s => /^an/i.test(s.handle) || s.name.split(' ').some(w => /^an/i.test(w))), activeId: 'anna' } }
export const LongNames: Story = {
  args: {
    speakers: [
      { id: 'long', name: 'Maximiliane Alexandra von Hohenberg-Schwarzenfels', handle: 'maximiliane.alexandra.hohenberg', color: 3 },
      ...SPEAKERS.slice(0, 2),
    ],
    activeId: 'long',
  },
}
