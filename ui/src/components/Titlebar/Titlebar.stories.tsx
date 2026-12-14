import type { Meta, StoryObj } from '@storybook/react-vite'
import { RecordingControl } from '../RecordingControl/RecordingControl'
import { SearchField } from '../SearchField/SearchField'
import { RecordingPlayground } from '../RecordingControl/recording-playground'
import { Titlebar } from './Titlebar'
import styles from './Titlebar.stories.module.css'

const frame = (...classes: string[]): Story['decorators'] => [Story => <div className={[styles.window, ...classes].join(' ')}><Story /></div>]

// The field as it stands closed; the search itself is in the SearchPanel stories.
const search = <SearchField value="" onValueChange={() => {}} placeholder="Search transcripts" aria-label="Search transcripts" shortcut={['mod', 'K']} />

const meta: Meta<typeof Titlebar> = {
  component: Titlebar,
  args: { search },
}
export default meta

type Story = StoryObj<typeof Titlebar>

export const Default: Story = { decorators: frame() }
// Back and Forward: off while there is nowhere to go, as at startup.
export const CanGoBack: Story = { args: { canGoBack: true }, decorators: frame() }
export const CanGoBackAndForward: Story = { args: { canGoBack: true, canGoForward: true }, decorators: frame() }
export const SidebarClosed: Story = { args: { sidebarOpen: false }, decorators: frame() }
export const InspectorClosed: Story = { args: { inspectorOpen: false }, decorators: frame() }
// While the app starts: no search, and every tool off until the backend answers.
export const Disabled: Story = { args: { disabled: true, search: undefined }, decorators: frame() }

// The window buttons are the system's, so here their place is only reserved.
export const WindowButtonsLeft: Story = { decorators: frame(styles.buttonsLeft) }
export const WindowButtonsRight: Story = { decorators: frame(styles.buttonsRight) }

export const Narrow: Story = { decorators: frame(styles.narrow) }
export const NarrowWindowButtonsRight: Story = { decorators: frame(styles.narrow, styles.buttonsRight) }

const MICS = [{ value: 'default-microphone', label: 'Default microphone' }]
const OUTPUTS = [{ value: 'default', label: 'System audio (default)' }]
const noop = () => {}
const recording = (
  <RecordingControl
    phase="live"
    elapsed="12:34"
    mic={{ on: true, device: 'default-microphone', devices: MICS, level: -18 }}
    system={{ on: false, device: 'default', devices: OUTPUTS }}
    onToggle={noop}
    onDeviceChange={noop}
    onStop={noop}
  />
)

// A recording in progress: its control before the tools, with the sidebar open or not.
export const WithRecording: Story = { args: { status: recording }, decorators: frame() }
export const WithRecordingSidebarClosed: Story = { args: { sidebarOpen: false, status: recording }, decorators: frame() }
export const WithRecordingNarrow: Story = { args: { status: recording }, decorators: frame(styles.narrow, styles.buttonsRight) }
// The control working, with made-up levels.
export const WithRecordingInteractive: Story = {
  args: { status: <RecordingPlayground micMode="speech" systemMode="music" delay={300} /> },
  decorators: frame(),
}
