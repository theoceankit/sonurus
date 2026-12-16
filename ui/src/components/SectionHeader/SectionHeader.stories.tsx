import type { Meta, StoryObj } from '@storybook/react-vite'
import { StateMatrix } from '../../foundations/StateMatrix'
import { IconButton } from '../IconButton/IconButton'
import { SectionHeader } from './SectionHeader'

const meta: Meta<typeof SectionHeader> = {
  component: SectionHeader,
  args: { title: 'Section title' },
}
export default meta

type Story = StoryObj<typeof SectionHeader>

const TRAILING = ['None', 'Meta', 'Action'] as const
const FOLDING = ['Expanded', 'Folded with a count'] as const

export const Matrix: Story = {
  render: () => (
    <StateMatrix
      states={TRAILING}
      wideCells
      rows={[{
        label: 'Trailing',
        render: trailing => {
          if (trailing === 'Meta') return <SectionHeader title="Section title" meta="13" />
          if (trailing === 'Action') return <SectionHeader title="Section title" action={<IconButton icon="search" label="Search" />} />
          return <SectionHeader title="Section title" />
        },
      }]}
    />
  ),
}

// A header that folds the section under it: the whole header is a button.
export const Folding: Story = {
  render: () => (
    <StateMatrix
      states={FOLDING}
      wideCells
      rows={[{
        label: 'Folding',
        render: state => (state === 'Expanded'
          ? <SectionHeader title="Section title" expanded onExpandedChange={() => {}} />
          : <SectionHeader title="Section title" meta="13" expanded={false} onExpandedChange={() => {}} />),
      }]}
    />
  ),
}

export const Example: Story = {}
