import type { Meta, StoryObj } from '@storybook/react-vite'
import { StateMatrix } from '../../foundations/StateMatrix'
import { LiveRecordingRow } from './LiveRecordingRow'
import styles from './LiveRecordingRow.stories.module.css'

const meta: Meta<typeof LiveRecordingRow> = {
  component: LiveRecordingRow,
  args: { title: '7 Nov 18:30 Meeting', phase: 'live' },
  decorators: [Story => <div className={styles.column}><Story /></div>],
}
export default meta

type Story = StoryObj<typeof LiveRecordingRow>

const STATES = ['Default', 'Hover'] as const
const row = (label: string, props: Partial<Parameters<typeof LiveRecordingRow>[0]>) => ({
  label,
  render: () => <div className={styles.column}><LiveRecordingRow title="7 Nov 18:30 Meeting" phase="live" {...props} /></div>,
})

export const Matrix: Story = {
  decorators: [Story => <Story />],
  render: () => (
    <StateMatrix
      states={STATES}
      rows={[
        row('Live', {}),
        row('Starting', { phase: 'starting' }),
        row('Stopping', { phase: 'stopping' }),
        row('Selected', { selected: true }),
        row('Menu open', { menuOpen: true }),
      ]}
    />
  ),
}

// The dot breathes. The time and Stop are in the title bar.
export const Live: Story = {}
// Starting and stopping, the dot is still and grey.
export const Starting: Story = { args: { phase: 'starting' } }
export const Stopping: Story = { args: { phase: 'stopping' } }
// Its page is open in the centre.
export const Selected: Story = { args: { selected: true } }
// Its menu, from a right click, is open.
export const MenuOpen: Story = { args: { menuOpen: true } }
export const LongTitle: Story = { args: { title: 'Quarterly planning with the whole product and design group, second half' } }
