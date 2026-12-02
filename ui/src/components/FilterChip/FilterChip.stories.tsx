import type { Meta, StoryObj } from '@storybook/react-vite'
import { StateMatrix } from '../../foundations/StateMatrix'
import { Avatar } from '../Avatar/Avatar'
import { Inline } from '../Inline/Inline'
import { FilterChip } from './FilterChip'
import styles from './FilterChip.stories.module.css'

const meta: Meta<typeof FilterChip> = {
  component: FilterChip,
  args: { label: 'Speaker', icon: 'speakers' },
}
export default meta

type Story = StoryObj<typeof FilterChip>

const anna = <Avatar size="xs" name="Anna Petrova" color={5} aria-hidden />

export const Off: Story = {}
export const Open: Story = { args: { open: true } }
export const OnSpeaker: Story = { args: { value: 'Anna Petrova', lead: anna } }
export const OnDate: Story = { args: { label: 'Date', icon: 'calendar', value: 'Last 7 days' } }

export const Row: Story = {
  render: () => (
    <Inline gap={2}>
      <FilterChip label="Speaker" icon="speakers" value="Anna Petrova" lead={anna} />
      <FilterChip label="Date" icon="calendar" />
    </Inline>
  ),
}

// A long choice is cut where the chip runs out of room.
export const LongValue: Story = {
  render: () => (
    <div className={styles.narrow}>
      <FilterChip label="Date" icon="calendar" value="28 Sep 2026 – 12 Dec 2026" />
    </div>
  ),
}

const STATES = ['Default', 'Hover', 'Pressed', 'Focus'] as const

export const Matrix: Story = {
  render: () => (
    <StateMatrix
      states={STATES}
      rows={[
        { label: 'Off', render: () => <FilterChip label="Speaker" icon="speakers" /> },
        { label: 'Open', render: () => <FilterChip label="Speaker" icon="speakers" open /> },
        { label: 'On', render: () => <FilterChip label="Speaker" icon="speakers" value="Anna Petrova" lead={anna} /> },
        { label: 'On, no lead', render: () => <FilterChip label="Date" icon="calendar" value="This year" /> },
      ]}
    />
  ),
}
