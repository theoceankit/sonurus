// Days as the API takes them: local dates written YYYY-MM-DD. The arithmetic runs on
// UTC dates, so no time zone or change of clocks moves a day.

export type Day = string
// A month written YYYY-MM.
export type Month = string

// 0 is Sunday, as Date.getDay() counts.
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

const pad = (value: number) => String(value).padStart(2, '0')

function toUtc(day: Day): Date {
  const [year, month, date] = day.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, date))
}

const fromUtc = (date: Date): Day => `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`

// The local date of a moment, today by default.
export const localDay = (moment = new Date()): Day => `${moment.getFullYear()}-${pad(moment.getMonth() + 1)}-${pad(moment.getDate())}`

export function addDays(day: Day, days: number): Day {
  const date = toUtc(day)
  date.setUTCDate(date.getUTCDate() + days)
  return fromUtc(date)
}

export const monthOf = (day: Day): Month => day.slice(0, 7)

export function addMonths(month: Month, months: number): Month {
  const [year, number] = month.split('-').map(Number)
  const index = year * 12 + number - 1 + months
  return `${Math.floor(index / 12)}-${pad((index % 12) + 1)}`
}

// The same day of another month, or its last day when that month is shorter.
export function sameDayIn(day: Day, months: number): Day {
  const month = addMonths(monthOf(day), months)
  const last = toUtc(addDays(`${addMonths(month, 1)}-01`, -1)).getUTCDate()
  return `${month}-${pad(Math.min(Number(day.slice(8)), last))}`
}

export const weekday = (day: Day) => toUtc(day).getUTCDay() as Weekday

// The weeks shown for a month, each of seven days, from the first day of the week:
// the days of the months around it fill the first and the last week.
export function monthWeeks(month: Month, firstDay: Weekday): Day[][] {
  const first = `${month}-01`
  let day = addDays(first, -((weekday(first) - firstDay + 7) % 7))
  const weeks: Day[][] = []
  do {
    const week: Day[] = []
    for (let i = 0; i < 7; i++) {
      week.push(day)
      day = addDays(day, 1)
    }
    weeks.push(week)
  } while (monthOf(day) === month)
  return weeks
}

export function monthLabel(month: Month): string {
  const [year, number] = month.split('-').map(Number)
  return `${MONTH_NAMES[number - 1]} ${year}`
}

// The names of the days of the week in the order shown, long and as headings.
export function weekdayNames(firstDay: Weekday): { long: string; short: string }[] {
  return Array.from({ length: 7 }, (_, i) => {
    const long = WEEKDAY_NAMES[(firstDay + i) % 7]
    return { long, short: long.slice(0, 2) }
  })
}

// 2026-10-04 as 4 Oct 2026, as the app writes dates everywhere.
export function formatDay(day: Day): string {
  const [year, month, date] = day.split('-').map(Number)
  return `${date} ${MONTH_NAMES[month - 1].slice(0, 3)} ${year}`
}

// The first day of the week where the user is, Monday when the system does not say.
export function firstDayOfWeek(locale = typeof navigator === 'undefined' ? 'en-GB' : navigator.language): Weekday {
  try {
    const info = (new Intl.Locale(locale) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } })
    const first = (info.getWeekInfo?.() ?? info.weekInfo)?.firstDay
    // Intl counts Monday as 1 and Sunday as 7.
    if (first) return (first % 7) as Weekday
  } catch {
    // An unknown locale: the default below.
  }
  return 1
}
