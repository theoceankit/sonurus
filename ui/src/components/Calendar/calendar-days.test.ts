import { describe, expect, it } from 'vitest'
import { addDays, addMonths, firstDayOfWeek, formatDay, localDay, monthWeeks, sameDayIn, weekday } from './calendar-days'

describe('calendar days', () => {
  it('adds days across months and years', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29')
  })

  it('keeps the day over a change of clocks', () => {
    expect(addDays('2026-03-28', 1)).toBe('2026-03-29')
    expect(addDays('2026-03-29', 1)).toBe('2026-03-30')
    expect(addDays('2026-10-25', 1)).toBe('2026-10-26')
  })

  it('moves by months, keeping the day where the month has it', () => {
    expect(addMonths('2026-12', 1)).toBe('2027-01')
    expect(addMonths('2026-01', -1)).toBe('2025-12')
    expect(sameDayIn('2026-01-31', 1)).toBe('2026-02-28')
    expect(sameDayIn('2026-03-15', -1)).toBe('2026-02-15')
  })

  it('lays a month out in whole weeks from the first day of the week', () => {
    const weeks = monthWeeks('2026-12', 1)
    expect(weeks[0][0]).toBe('2026-11-30')
    expect(weeks.at(-1)!.at(-1)).toBe('2027-01-03')
    expect(weeks.every(week => week.length === 7)).toBe(true)
    expect(monthWeeks('2026-12', 0)[0][0]).toBe('2026-11-29')
    // February 2026 starts on a Sunday: with Sunday first it is exactly four weeks.
    expect(monthWeeks('2026-02', 0)).toHaveLength(4)
    expect(monthWeeks('2026-08', 1)).toHaveLength(6)
  })

  it('names the day of the week', () => {
    expect(weekday('2026-12-02')).toBe(3)
  })

  it('writes a day as the app does', () => {
    expect(formatDay('2026-10-04')).toBe('4 Oct 2026')
  })

  it('takes the local date of a moment', () => {
    expect(localDay(new Date(2026, 0, 5, 23, 30))).toBe('2026-01-05')
  })

  it('starts the week where the locale says, Monday when unknown', () => {
    expect(firstDayOfWeek('ru-RU')).toBe(1)
    expect(firstDayOfWeek('en-US')).toBe(0)
    expect(firstDayOfWeek('not a locale')).toBe(1)
  })
})
