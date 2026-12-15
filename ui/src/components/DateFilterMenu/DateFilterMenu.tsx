import { useState, type ComponentPropsWithRef } from 'react'
import { cx } from '../../styles/cx'
import { Button } from '../Button/Button'
import { Calendar } from '../Calendar/Calendar'
import { formatDay, type Day, type Weekday } from '../Calendar/calendar-days'
import { DateField } from '../DateField/DateField'
import { Inline } from '../Inline/Inline'
import { MenuSurface } from '../Menu/Menu'
import { MenuItem } from '../MenuItem/MenuItem'
import { Stack } from '../Stack/Stack'
import styles from './DateFilterMenu.module.css'

export type DatePreset = 'today' | 'week' | 'month' | 'year'

// Dates are local, YYYY-MM-DD, both ends included; either end of a range may be open.
export type DateFilter = { preset: DatePreset } | { preset: 'custom'; from?: Day; to?: Day }

export const PRESET_LABELS: Record<DatePreset, string> = {
  today: 'Today',
  week: 'Last 7 days',
  month: 'Last 30 days',
  year: 'This year',
}

// What the chip of a chosen filter says.
export function dateFilterLabel(filter: DateFilter): string {
  if (filter.preset !== 'custom') return PRESET_LABELS[filter.preset]
  const { from, to } = filter
  if (from && to) return from === to ? formatDay(from) : `${formatDay(from)} – ${formatDay(to)}`
  if (from) return `From ${formatDay(from)}`
  if (to) return `Until ${formatDay(to)}`
  return 'Any date'
}

export const rangeError = (from?: Day | null, to?: Day | null) => (from && to && from > to ? 'From must not be after To' : undefined)

export interface RangeDraft {
  from: Day | null
  to: Day | null
  // The end the next click on the calendar sets; null with the calendar closed.
  picking: 'from' | 'to' | null
}

// A click on a day, as on booking sites. Picking From sets it and goes on to To,
// dropping a To that would now come before it. Picking To ends the range there, or,
// on a day before From, starts it again from that day and still waits for To.
export function pickDay({ from, to, picking }: RangeDraft, day: Day): RangeDraft {
  if (picking === 'from') return { from: day, to: to && to >= day ? to : null, picking: 'to' }
  if (from && day < from) return { from: day, to: null, picking: 'to' }
  return { from, to: day, picking: null }
}

type DateFilterMenuProps = Omit<ComponentPropsWithRef<'div'>, 'onChange'> & {
  value: DateFilter | null
  onChange: (filter: DateFilter) => void
  // Where the week starts in the calendar.
  firstDay: Weekday
  // For a story: a calendar open, and what counts as today.
  initialPicking?: 'from' | 'to'
  today?: Day
}

// The panel of the Date filter: a range of one's own on top, picked on a calendar
// that opens under its fields; under it the presets, each chosen at once; at the
// bottom Apply, for the range, once it has a day.
export function DateFilterMenu({ value, onChange, initialPicking, today, firstDay, className, ...props }: DateFilterMenuProps) {
  const custom = value?.preset === 'custom' ? value : null
  const [draft, setDraft] = useState<RangeDraft>({ from: custom?.from ?? null, to: custom?.to ?? null, picking: initialPicking ?? null })
  const { from, to, picking } = draft
  const error = rangeError(from, to)
  const empty = !from && !to
  const toggle = (end: 'from' | 'to') => setDraft({ ...draft, picking: picking === end ? null : end })

  return (
    <MenuSurface className={cx(styles.menu, className)} {...props}>
      <Stack gap={2} align="stretch" padding={1}>
        <Inline gap={2} align="start">
          <DateField
            label="From"
            value={from}
            open={picking === 'from'}
            className={styles.day}
            onClick={() => toggle('from')}
            onClear={() => setDraft({ ...draft, from: null })}
          />
          <DateField
            label="To"
            value={to}
            open={picking === 'to'}
            className={styles.day}
            onClick={() => toggle('to')}
            onClear={() => setDraft({ ...draft, to: null })}
          />
        </Inline>
        {picking && (
          <Calendar
            autoFocus
            aria-label={picking === 'from' ? 'Choose the first day' : 'Choose the last day'}
            from={from}
            to={to}
            picking={picking}
            today={today}
            firstDay={firstDay}
            onSelect={day => setDraft(pickDay(draft, day))}
          />
        )}
        {error && <span role="alert" className={styles.error}>{error}</span>}
      </Stack>
      <Stack gap="half" align="stretch" role="group" aria-label="Recorded" className={styles.presets}>
        {(Object.keys(PRESET_LABELS) as DatePreset[]).map(preset => (
          <MenuItem key={preset} selected={value?.preset === preset} onClick={() => onChange({ preset })}>
            {PRESET_LABELS[preset]}
          </MenuItem>
        ))}
      </Stack>
      {!empty && (
        <Inline justify="end" padding={1} className={styles.apply}>
          <Button
            variant="primary"
            size="small"
            disabled={Boolean(error)}
            onClick={() => onChange({ preset: 'custom', from: from ?? undefined, to: to ?? undefined })}
          >
            Apply
          </Button>
        </Inline>
      )}
    </MenuSurface>
  )
}
