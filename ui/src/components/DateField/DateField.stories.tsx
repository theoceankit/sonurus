import type { Meta, StoryObj } from '@storybook/react-vite'
import { StateMatrix } from '../../foundations/StateMatrix'
import { DateField } from './DateField'
import styles from './DateField.stories.module.css'

const meta: Meta<typeof DateField> = {
  component: DateField,
  args: { label: 'From', value: null, onClear: () => {} },
  decorators: [Story => <div className={styles.box}><Story /></div>],
}
export default meta

type Story = StoryObj<typeof DateField>

export const Empty: Story = {}
export const Filled: Story = { args: { value: '2026-10-04' } }
export const Open: Story = { args: { value: '2026-10-04', open: true } }

const STATES = ['Default', 'Hover', 'Focus'] as const

export const Matrix: Story = {
  decorators: [Story => <Story />],
  render: () => (
    <StateMatrix
      states={STATES}
      rows={[
        { label: 'Empty', render: () => <div className={styles.box}><DateField label="From" value={null} /></div> },
        { label: 'Filled', render: () => <div className={styles.box}><DateField label="From" value="2026-10-04" onClear={() => {}} /></div> },
        { label: 'Open', render: () => <div className={styles.box}><DateField label="From" value="2026-10-04" open onClear={() => {}} /></div>, skip: ['Focus'] },
      ]}
    />
  ),
}
