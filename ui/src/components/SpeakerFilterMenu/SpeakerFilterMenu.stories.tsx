import type { Meta, StoryObj } from '@storybook/react-vite'
import { SPEAKERS } from '../SearchPanel/search-stories-data'
import { SpeakerFilterMenu } from './SpeakerFilterMenu'

const meta: Meta<typeof SpeakerFilterMenu> = {
  component: SpeakerFilterMenu,
  args: { speakers: SPEAKERS, onSelect: () => {} },
}
export default meta

type Story = StoryObj<typeof SpeakerFilterMenu>

export const Default: Story = {}
export const Selected: Story = { args: { selectedId: 'lena' } }
// By a word of the name or by the handle.
export const Searching: Story = { args: { initialQuery: 'an' } }
export const ByHandle: Story = { args: { initialQuery: '@sofia' } }
export const NoMatch: Story = { args: { initialQuery: 'zed' } }
export const NoNamedSpeakers: Story = { args: { speakers: [] } }
