import type { Meta, StoryObj } from '@storybook/react-vite'
import { Inline } from '../Inline/Inline'
import { Stack } from '../Stack/Stack'
import { useFakeLevel, type FakeLevelMode } from './fake-level'
import { LevelBars } from './LevelBars'

const meta: Meta<typeof LevelBars> = {
  component: LevelBars,
  args: { level: -20 },
}
export default meta

type Story = StoryObj<typeof LevelBars>

export const Silence: Story = { args: { level: null } }
export const Quiet: Story = { args: { level: -45 } }
export const Speech: Story = { args: { level: -20 } }
export const FullScale: Story = { args: { level: 0 } }

function Live({ mode }: { mode: FakeLevelMode }) {
  const level = useFakeLevel(mode)
  return (
    <Inline gap={2} align="center">
      <LevelBars level={level} />
      <span>{mode}</span>
    </Inline>
  )
}

// Each source as the backend would send it, ten times a second.
export const Moving: Story = {
  render: () => (
    <Stack gap={2}>
      {(['speech', 'music', 'loud', 'silence'] as const).map(mode => <Live key={mode} mode={mode} />)}
    </Stack>
  ),
}
