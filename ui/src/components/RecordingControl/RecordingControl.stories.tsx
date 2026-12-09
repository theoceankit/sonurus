import type { Meta, StoryObj } from '@storybook/react-vite'
import { StateMatrix } from '../../foundations/StateMatrix'
import type { FakeLevelMode } from '../LevelBars/fake-level'
import { RecordingControl } from './RecordingControl'
import { MIC, RecordingPlayground, SYSTEM } from './recording-playground'

const noop = () => {}

const meta: Meta<typeof RecordingControl> = {
  component: RecordingControl,
  args: { phase: 'live', elapsed: '12:34', mic: MIC, system: SYSTEM, onToggle: noop, onDeviceChange: noop, onStop: noop, onOpen: noop },
}
export default meta

type Story = StoryObj<typeof RecordingControl>

const STATES = ['Default', 'Hover', 'Focus'] as const
const row = (label: string, args: Partial<Parameters<typeof RecordingControl>[0]>, skip?: (typeof STATES)[number][]) => ({
  label,
  skip,
  render: () => <RecordingControl {...meta.args as Parameters<typeof RecordingControl>[0]} {...args} />,
})

export const Matrix: Story = {
  render: () => (
    <StateMatrix
      states={STATES}
      rows={[
        row('Both on', {}),
        row('Microphone muted', { mic: { ...MIC, on: false } }),
        row('Both muted', { mic: { ...MIC, on: false }, system: { ...SYSTEM, on: false } }),
        row('Silence', { mic: { ...MIC, level: null }, system: { ...SYSTEM, level: null } }),
        row('Turning on', { system: { ...SYSTEM, on: true, pending: true, level: null } }),
        row('No system audio', { system: { ...SYSTEM, on: false, devices: [], unavailable: 'No system audio can be recorded on this computer' } }),
        row('Starting', { phase: 'starting', elapsed: '0:00' }),
        row('Stopping', { phase: 'stopping' }),
      ]}
    />
  ),
}

export const BothOn: Story = {}
export const MicrophoneMuted: Story = { args: { mic: { ...MIC, on: false } } }
// Recorded with the microphone only: system audio waits, off, to be turned on.
export const SystemAudioNotRecorded: Story = { args: { system: { ...SYSTEM, on: false } } }
// Shown on at once; its sound comes once the backend has started the capture.
export const TurningOn: Story = { args: { system: { ...SYSTEM, on: true, pending: true, level: null } } }
export const NoSystemAudio: Story = {
  args: { system: { ...SYSTEM, on: false, devices: [], unavailable: 'No system audio can be recorded on this computer' } },
}
export const Starting: Story = { args: { phase: 'starting', elapsed: '0:00' } }
export const Stopping: Story = { args: { phase: 'stopping' } }
export const LongRecording: Story = { args: { elapsed: '1:02:03' } }

export const Interactive: StoryObj<{ micMode: FakeLevelMode; systemMode: FakeLevelMode; delay: number }> = {
  args: { micMode: 'speech', systemMode: 'music', delay: 300 },
  argTypes: {
    micMode: { control: 'inline-radio', options: ['speech', 'music', 'loud', 'silence'] },
    systemMode: { control: 'inline-radio', options: ['speech', 'music', 'loud', 'silence'] },
    delay: { control: { type: 'range', min: 0, max: 2000, step: 100 } },
  },
  // Only the made-up sound and the backend's delay: the rest is the control's own state.
  parameters: { controls: { include: ['micMode', 'systemMode', 'delay'] } },
  render: args => <RecordingPlayground {...args} />,
}
