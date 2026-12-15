import { useState } from 'react'
import { useApi } from '../../api/ApiProvider'
import { ApiError } from '../../api/client'
import { useCalendarEvents, useCalendars, useLinkEvent, useUnlinkEvent } from '../../api/queries'
import type { RecordingEvent, TranscriptListItem } from '../../api/types'
import { localDay, type Day } from '../../components/Calendar/calendar-days'
import { EventPickerModal } from '../../components/EventPickerModal/EventPickerModal'
import { toast } from '../../components/Toast/toast-store'
import { useFirstDayOfWeek } from '../../platform/settings'
import { useSettingsDialog } from '../Settings/SettingsProvider'
import { dayBounds, eventKey, recordingDay, recordingSpan } from './recording-event'

// The calendar event of the recording open in the editor: what its header shows and
// does, and the window that links it (Link to event, Change event).
export function useRecordingEvent(transcriptId: number, event: RecordingEvent | null, listed: TranscriptListItem | undefined) {
  const api = useApi()
  const settings = useSettingsDialog()
  const today = localDay(api.now())
  const firstDay = useFirstDayOfWeek()
  const [picker, setPicker] = useState({ open: false, changing: false })
  const [day, setDay] = useState<Day>(() => recordingDay(listed) ?? today)
  const [error, setError] = useState<string | null>(null)
  const bounds = dayBounds(day)
  const calendars = useCalendars()
  const events = useCalendarEvents(bounds.from, bounds.to, picker.open)
  const link = useLinkEvent()
  const unlink = useUnlinkEvent()

  const openPicker = (changing: boolean) => {
    setDay(recordingDay(listed) ?? today)
    setError(null)
    setPicker({ open: true, changing })
  }
  const close = () => setPicker(current => ({ ...current, open: false }))

  const header = {
    event,
    onLinkEvent: () => openPicker(false),
    onChangeEvent: () => openPicker(true),
    onUnlinkEvent: () => unlink.mutate(transcriptId, {
      onError: failure => toast({ message: `Failed to unlink the event: ${failure.message}`, type: 'error' }),
    }),
  }

  const modal = (
    <EventPickerModal
      open={picker.open}
      onOpenChange={open => { if (!open) close() }}
      changing={picker.changing}
      day={day}
      today={today}
      firstDay={firstDay}
      onDayChange={next => { setDay(next); setError(null) }}
      events={events.isError ? [] : events.data}
      calendars={calendars.data ?? []}
      span={recordingSpan(listed)}
      linked={event ? { calendar_id: event.calendar_id, uid: event.uid, start: event.start } : null}
      picking={link.isPending}
      error={error}
      onPick={picked => link.mutate({ transcriptId, event: eventKey(picked) }, {
        onSuccess: close,
        onError: failure => {
          setError(failure.message)
          // The event left the cache meanwhile: the list as it is now.
          if (failure instanceof ApiError && failure.status === 409) void events.refetch()
        },
      })}
      onOpenSettings={() => { close(); settings.open('integrations') }}
    />
  )
  return { header, modal }
}
