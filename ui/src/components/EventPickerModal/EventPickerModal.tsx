import { useState, type ReactNode } from 'react'
import type { Calendar as CalendarItem, CalendarEvent, RecordingEventKey } from '../../api/types'
import { beyondCache, CACHE_DAYS, orderDayEvents } from '../../screens/Editor/recording-event'
import { cx } from '../../styles/cx'
import { Button } from '../Button/Button'
import { Calendar } from '../Calendar/Calendar'
import { addDays, formatDay, type Day, type Weekday } from '../Calendar/calendar-days'
import { Icon } from '../Icon/Icon'
import { IconButton } from '../IconButton/IconButton'
import { Modal } from '../Modal/Modal'
import { ModalBody } from '../ModalBody/ModalBody'
import { ModalFooter } from '../ModalFooter/ModalFooter'
import { ModalHeader } from '../ModalHeader/ModalHeader'
import { Stack } from '../Stack/Stack'
import { Tooltip } from '../Tooltip/Tooltip'
import styles from './EventPickerModal.module.css'

export interface EventPickerModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onExited?: () => void
  // Change event: the recording has one already.
  changing?: boolean
  // The day whose events are listed, and today, for the calendar and the cache.
  day: Day
  today: Day
  // Where the week starts in the calendar.
  firstDay: Weekday
  onDayChange: (day: Day) => void
  // The cached events of the day; undefined while they load.
  events: CalendarEvent[] | undefined
  calendars: CalendarItem[]
  // When the recording ran, for the events it overlaps; null for an import.
  span: { start: number; end: number } | null
  // The event the recording is linked to now.
  linked?: RecordingEventKey | null
  onPick: (event: CalendarEvent) => void
  // A link is being made.
  picking?: boolean
  // Why the last link failed.
  error?: string | null
  onOpenSettings: () => void
  preview?: boolean
}

const pad = (value: number) => String(value).padStart(2, '0')
const timeOf = (iso: string) => {
  const date = new Date(iso)
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}
const sameEvent = (event: CalendarEvent, key: RecordingEventKey | null | undefined) =>
  !!key && event.calendar_id === key.calendar_id && event.uid === key.uid && Date.parse(event.start) === Date.parse(key.start)

function EventRow({ event, calendar, linked, disabled, onPick }: { event: CalendarEvent; calendar: string; linked: boolean; disabled: boolean; onPick: () => void }) {
  return (
    <button type="button" className={cx(styles.row, linked && styles.linked)} disabled={linked || disabled} onClick={onPick}>
      <Tooltip text={event.title} whenCut><span className={styles.rowTitle}>{event.title}</span></Tooltip>
      <span className={styles.rowTime}>{timeOf(event.start)}–{timeOf(event.end)}</span>
      <span className={styles.rowMeta}>
        {calendar}
        {linked && <span className={styles.linkedMark}><Icon name="check" size={12} />Linked</span>}
      </span>
    </button>
  )
}

function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <Stack gap={2} align="center" className={styles.empty}>
      <span className={styles.emptyTitle}>{title}</span>
      {children}
    </Stack>
  )
}

// Link to event and Change event: the cached events of a day, those the recording
// overlaps on top; the arrows and the day itself go to another day.
export function EventPickerModal({
  open, onOpenChange, onExited, changing, day, today, firstDay, onDayChange, events, calendars, span, linked, onPick, picking = false, error, onOpenSettings, preview,
}: EventPickerModalProps) {
  const [choosingDay, setChoosingDay] = useState(false)
  // Each opening starts on the list.
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setChoosingDay(false)
  }
  const calendarName = (id: string) => calendars.find(c => c.id === id)?.name || 'Calendar'
  const { overlapping, others } = orderDayEvents(events ?? [], span)
  const rows = (list: CalendarEvent[]) => list.map(event => (
    <EventRow
      key={`${event.calendar_id} ${event.uid} ${event.start}`}
      event={event}
      calendar={calendarName(event.calendar_id)}
      linked={sameEvent(event, linked)}
      disabled={picking}
      onPick={() => onPick(event)}
    />
  ))

  const list = () => {
    if (calendars.length === 0) {
      return (
        <Empty title="No calendars">
          <span className={styles.emptyText}>Add a calendar in Settings to link recordings to its events.</span>
          <Button size="small" onClick={onOpenSettings}>Open settings</Button>
        </Empty>
      )
    }
    if (events === undefined) return <Empty title="Loading events…" />
    if (events.length === 0) {
      return <Empty title={beyondCache(day, today) ? `Calendars keep the events of the last ${CACHE_DAYS} days` : 'No events on this day'} />
    }
    if (overlapping.length === 0) return <div className={styles.list}>{rows(others)}</div>
    return (
      <div className={styles.list}>
        <span className={styles.part}>During the recording</span>
        {rows(overlapping)}
        {others.length > 0 && <span className={styles.part}>Other events</span>}
        {rows(others)}
      </div>
    )
  }

  return (
    <Modal open={open} preview={preview} onExited={onExited} onOpenChange={onOpenChange}>
      <ModalHeader title={changing ? 'Change event' : 'Link to event'} />
      <ModalBody>
        <Stack gap={3} align="stretch">
          <div className={styles.dayRow}>
            <IconButton icon="arrow-left" label="Previous day" onClick={() => onDayChange(addDays(day, -1))} />
            <button type="button" className={styles.day} aria-label="Choose a day" aria-expanded={choosingDay} onClick={() => setChoosingDay(!choosingDay)}>
              <Icon name="calendar" size={12} />
              {formatDay(day)}
            </button>
            <IconButton icon="arrow-right" label="Next day" onClick={() => onDayChange(addDays(day, 1))} />
          </div>
          {choosingDay
            ? <Calendar from={day} to={day} picking="from" today={today} firstDay={firstDay} autoFocus onSelect={next => { setChoosingDay(false); onDayChange(next) }} className={styles.calendar} />
            : list()}
          {error && <span role="alert" className={styles.error}>{error}</span>}
        </Stack>
      </ModalBody>
      <ModalFooter />
    </Modal>
  )
}
