import type { Meta, StoryObj } from '@storybook/react-vite'
import { useState } from 'react'
import { pickDay, type RangeDraft } from '../DateFilterMenu/DateFilterMenu'
import { Calendar } from './Calendar'
import styles from './Calendar.stories.module.css'

const meta: Meta<typeof Calendar> = {
  component: Calendar,
  // A fixed today, so the stories do not change with the date.
  args: { today: '2026-12-02', firstDay: 1, picking: 'from', onSelect: () => {} },
  decorators: [Story => <div className={styles.box}><Story /></div>],
}
export default meta

type Story = StoryObj<typeof Calendar>

export const Today: Story = {}
// The ends filled, a band between them, rounded where a week starts or ends.
export const Range: Story = { args: { from: '2026-11-04', to: '2026-11-19', picking: 'to' } }
export const RangeInOneWeek: Story = { args: { from: '2026-11-10', to: '2026-11-13', picking: 'to' } }
// One day: From and To the same.
export const OneDay: Story = { args: { from: '2026-11-10', to: '2026-11-10', picking: 'to' } }
// From only: To is next, and the days up to the pointer show the range it would make.
export const FromChosen: Story = { args: { from: '2026-11-10', picking: 'to' } }
// To only: everything before it.
export const ToOnly: Story = { args: { to: '2026-11-19', picking: 'from' } }
// Weeks from Sunday, where the system says so.
export const SundayFirst: Story = { args: { firstDay: 0, from: '2026-11-04', to: '2026-11-19', picking: 'to' } }

// Picking for real: a first click sets From, the second To; a day before From starts again.
export const Interactive: Story = {
  render: args => {
    const [draft, setDraft] = useState<RangeDraft>({ from: null, to: null, picking: 'from' })
    return <Calendar {...args} from={draft.from} to={draft.to} picking={draft.picking ?? 'from'} onSelect={day => setDraft(pickDay({ ...draft, picking: draft.picking ?? 'from' }, day))} />
  },
}
