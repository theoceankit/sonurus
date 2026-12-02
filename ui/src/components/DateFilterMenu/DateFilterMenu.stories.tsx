import type { Meta, StoryObj } from '@storybook/react-vite'
import { DateFilterMenu } from './DateFilterMenu'

const meta: Meta<typeof DateFilterMenu> = {
  component: DateFilterMenu,
  // A fixed today, so the stories do not change with the date.
  args: { value: null, onChange: () => {}, today: '2026-12-02', firstDay: 1 },
}
export default meta

type Story = StoryObj<typeof DateFilterMenu>

export const Default: Story = {}
export const PresetChosen: Story = { args: { value: { preset: 'week' } } }
export const CustomRange: Story = { args: { value: { preset: 'custom', from: '2026-11-02', to: '2026-11-20' } } }
// Either end may stay open.
export const OpenEnded: Story = { args: { value: { preset: 'custom', from: '2026-11-02' } } }
// A field opens its calendar under the fields; the other end of the range is marked on it.
export const PickingFrom: Story = { args: { value: { preset: 'custom', to: '2026-11-20' }, initialPicking: 'from' } }
export const PickingTo: Story = { args: { value: { preset: 'custom', from: '2026-11-02', to: '2026-11-20' }, initialPicking: 'to' } }
// From after To, as a range kept from before could be: Apply is off and says why.
export const FromAfterTo: Story = { args: { value: { preset: 'custom', from: '2026-10-12', to: '2026-10-04' } } }
