import * as Popover from '@radix-ui/react-popover'
import { useId, type ReactNode } from 'react'
import type { RecordingEvent } from '../../api/types'
import { formatEventTime } from '../../screens/Editor/recording-event'
import { Button } from '../Button/Button'
import { Inline } from '../Inline/Inline'
import { Stack } from '../Stack/Stack'
import { Tooltip } from '../Tooltip/Tooltip'
import styles from './EventPopover.module.css'

type Person = RecordingEvent['attendees'][number]

interface EventPopoverProps {
  event: RecordingEvent
  open?: boolean
  onOpenChange?: (open: boolean) => void
  // The button it opens from, inside Popover.Trigger.
  children: ReactNode
  onChangeEvent: () => void
  onUnlink: () => void
}

// A name with its address under it, or whichever of the two the calendar gave.
function PersonLine({ person }: { person: Person }) {
  return (
    <>
      <Tooltip text={person.name || person.email || 'Unknown'} whenCut><span className={styles.name}>{person.name || person.email || 'Unknown'}</span></Tooltip>
      {person.name && person.email && <Tooltip text={person.email} whenCut><span className={styles.email}>{person.email}</span></Tooltip>}
    </>
  )
}

function People({ label, children }: { label: string; children: ReactNode }) {
  const labelId = useId()
  return (
    <div role="group" aria-labelledby={labelId}>
      <Stack gap={1} align="stretch">
        <span id={labelId} className={styles.label}>{label}</span>
        {children}
      </Stack>
    </div>
  )
}

// The calendar event of a recording, as it was when the recording was linked to it.
export function EventPopover({ event, open, onOpenChange, children, onChangeEvent, onUnlink }: EventPopoverProps) {
  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      {children}
      <Popover.Portal>
        <Popover.Content side="bottom" align="start" sideOffset={4} collisionPadding={8} aria-label={event.title} className={styles.popover}>
          <Stack gap={3} align="stretch">
            <Stack gap={1} align="stretch">
              <span className={styles.title}>{event.title}</span>
              <span className={styles.meta}>{formatEventTime(event)}</span>
              <span className={styles.meta}>{event.calendar_name}</span>
            </Stack>
            {event.organizer && (
              <People label="Organizer">
                <span className={styles.person}><PersonLine person={event.organizer} /></span>
              </People>
            )}
            {event.attendees.length > 0 && (
              <People label="Participants">
                <ul className={styles.people}>
                  {event.attendees.map((person, index) => (
                    <li key={`${person.email ?? person.name}-${index}`} className={styles.person}><PersonLine person={person} /></li>
                  ))}
                </ul>
              </People>
            )}
            <Inline gap={1} justify="end">
              <Button variant="ghost" size="small" onClick={onUnlink}>Unlink</Button>
              <Button size="small" onClick={onChangeEvent}>Change event</Button>
            </Inline>
          </Stack>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
