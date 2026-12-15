import { useEffect, useRef, useState, type ComponentPropsWithRef, type KeyboardEvent } from 'react'
import { cx } from '../../styles/cx'
import { IconButton } from '../IconButton/IconButton'
import {
  addDays, addMonths, localDay, monthLabel, monthOf, monthWeeks, sameDayIn, weekday, weekdayNames,
  type Day, type Weekday,
} from './calendar-days'
import styles from './Calendar.module.css'

type CalendarProps = Omit<ComponentPropsWithRef<'div'>, 'onSelect'> & {
  // The ends of the range, either of them open.
  from?: Day | null
  to?: Day | null
  // The end the next click sets. While it is To, the days from From to the one under
  // the pointer show the range that click would make.
  picking: 'from' | 'to'
  onSelect: (day: Day) => void
  // Where the week starts: the app's setting (useFirstDayOfWeek).
  firstDay: Weekday
  // For a story or a test: what counts as today.
  today?: Day
  // Takes the focus as it opens.
  autoFocus?: boolean
}

const dayLabel = (day: Day) => new Date(`${day}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })

// One month to pick a range of days on, as booking sites do: the ends are filled
// circles and a band joins them. The arrow keys move a day or a week, Page Up and
// Page Down a month, Home and End to the ends of the week; the focus stays on one
// day, so Tab passes over the grid in one step.
export function Calendar({ from, to, picking, onSelect, today = localDay(), firstDay, autoFocus, className, ...props }: CalendarProps) {
  // Opens on the end being picked, else on the other end, else on today.
  const [focused, setFocused] = useState<Day>(() => (picking === 'to' ? to ?? from : from ?? to) ?? today)
  const [month, setMonth] = useState(monthOf(focused))
  const [pointed, setPointed] = useState<Day | null>(null)
  const grid = useRef<HTMLDivElement>(null)
  const moveFocus = useRef(Boolean(autoFocus))

  useEffect(() => {
    if (!moveFocus.current) return
    moveFocus.current = false
    grid.current?.querySelector<HTMLButtonElement>(`[data-day="${focused}"]`)?.focus()
  }, [focused, month])

  const goTo = (day: Day) => {
    moveFocus.current = true
    setFocused(day)
    setMonth(monthOf(day))
  }

  const onKeyDown = (event: KeyboardEvent) => {
    const start = (weekday(focused) - firstDay + 7) % 7
    const moves: Record<string, () => Day> = {
      ArrowLeft: () => addDays(focused, -1),
      ArrowRight: () => addDays(focused, 1),
      ArrowUp: () => addDays(focused, -7),
      ArrowDown: () => addDays(focused, 7),
      PageUp: () => sameDayIn(focused, -1),
      PageDown: () => sameDayIn(focused, 1),
      Home: () => addDays(focused, -start),
      End: () => addDays(focused, 6 - start),
    }
    const move = moves[event.key]
    if (!move) return
    event.preventDefault()
    goTo(move())
  }

  const flip = (by: -1 | 1) => {
    setMonth(addMonths(month, by))
    setFocused(sameDayIn(focused, by))
  }

  // The range on the screen: as chosen, or as a click on the day under the pointer
  // (or in keyboard focus) would make it while To is being picked.
  // From itself, still under the pointer after the click that set it, is no preview:
  // it shows as chosen at once.
  const hovered = picking === 'to' && from && pointed && pointed > from ? pointed : null
  const low = from ?? null
  const high = hovered ?? to ?? null
  const ranged = Boolean(low && high && low < high)

  return (
    <div className={cx(styles.calendar, className)} {...props}>
      <div className={styles.header}>
        <span className={styles.month} aria-live="polite">{monthLabel(month)}</span>
        <IconButton icon="arrow-left" size="small" label="Previous month" onClick={() => flip(-1)} />
        <IconButton icon="arrow-right" size="small" label="Next month" onClick={() => flip(1)} />
      </div>
      <div ref={grid} role="grid" aria-label={monthLabel(month)} className={styles.grid} onKeyDown={onKeyDown} onPointerLeave={() => setPointed(null)}>
        <div role="row" className={styles.week}>
          {weekdayNames(firstDay).map(name => (
            <span key={name.long} role="columnheader" aria-label={name.long} className={styles.weekday}>{name.short}</span>
          ))}
        </div>
        {monthWeeks(month, firstDay).map(week => (
          <div key={week[0]} role="row" className={styles.week}>
            {week.map(day => {
              const isLow = day === low
              const isHigh = day === high
              const inside = ranged && day > low! && day < high!
              const preview = hovered !== null && isHigh && day !== to
              return (
                <span
                  key={day}
                  role="gridcell"
                  aria-selected={isLow || isHigh || inside}
                  className={cx(
                    styles.cell,
                    inside && styles.inside,
                    ranged && isLow && styles.rangeStart,
                    ranged && isHigh && styles.rangeEnd,
                  )}
                >
                  <button
                    type="button"
                    data-day={day}
                    tabIndex={day === focused ? 0 : -1}
                    aria-label={dayLabel(day)}
                    aria-current={day === today ? 'date' : undefined}
                    className={cx(
                      styles.day,
                      monthOf(day) !== month && styles.outside,
                      day === today && styles.today,
                      (isLow || isHigh) && !preview && styles.end,
                      preview && styles.preview,
                    )}
                    onPointerEnter={() => setPointed(day)}
                    onFocus={() => { setFocused(day); setPointed(day) }}
                    onClick={() => onSelect(day)}
                  >
                    {Number(day.slice(8))}
                  </button>
                </span>
              )
            })}
          </div>
        ))}
      </div>
    </div>
  )
}
