import { useEffect, useState } from 'react'
import { useCalendars, useRenameCalendar } from '../../api/queries'
import type { Calendar } from '../../api/types'
import { Button } from '../../components/Button/Button'
import { CalendarRow } from '../../components/CalendarRow/CalendarRow'
import { Inline } from '../../components/Inline/Inline'
import { Modal } from '../../components/Modal/Modal'
import { ModalBody } from '../../components/ModalBody/ModalBody'
import { ModalFooter } from '../../components/ModalFooter/ModalFooter'
import { ModalHeader } from '../../components/ModalHeader/ModalHeader'
import { SectionCard } from '../../components/SectionCard/SectionCard'
import { Stack } from '../../components/Stack/Stack'
import { TextField } from '../../components/TextField/TextField'
import { toast } from '../../components/Toast/toast-store'
import type { CalendarResult } from '../../platform/electron-api'
import { calendarMeta, calendarName } from './calendars'
import { ConfirmDialog } from './ConfirmDialog'
import styles from './Settings.module.css'

const ADDRESS_HELP = 'The private address of the calendar in iCal format. Google Calendar: Settings and sharing, Secret address in iCal format. Outlook: Settings, Calendar, Shared calendars, Publish a calendar, the ICS link.'

// "Updated 5 min ago" moves on while Settings stays open.
function useMinute(): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30_000)
    return () => clearInterval(timer)
  }, [])
  return now
}

function said(result: CalendarResult, what: string): boolean {
  if (result.error) {
    toast({ message: `${what}: ${result.error}`, type: 'error' })
    return false
  }
  return !result.canceled
}

function failed(what: string) {
  return (error: unknown) => toast({ message: `${what}: ${(error as Error).message}`, type: 'error' })
}

function AddAddressDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [address, setAddress] = useState('')
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const add = async () => {
    if (busy) return
    if (!address.trim()) {
      setError('Enter the address of the calendar')
      return
    }
    setBusy(true)
    try {
      const result = await window.electronAPI.addCalendarUrl(address.trim(), name.trim() || undefined)
      if (result.error) {
        setError(result.error)
        return
      }
      onClose()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal open={open} onExited={() => { setAddress(''); setName(''); setError(null) }}
      onOpenChange={next => { if (!next && !busy) onClose() }}>
      <ModalHeader title="Add a calendar by address" />
      <ModalBody>
        <Stack gap={3}>
          <TextField
            label="Address"
            value={address}
            helper={error ? undefined : ADDRESS_HELP}
            error={error ?? undefined}
            disabled={busy}
            spellCheck={false}
            autoComplete="off"
            data-modal-start
            onChange={event => { setAddress(event.target.value); setError(null) }}
            onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); void add() } }}
          />
          <TextField
            label="Name"
            optional
            value={name}
            helper="The calendar's own name if left empty"
            disabled={busy}
            onChange={event => setName(event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); void add() } }}
          />
        </Stack>
      </ModalBody>
      <ModalFooter cancel={{ children: 'Cancel', disabled: busy }} confirm={{ children: 'Add', loading: busy, onClick: () => void add() }} />
    </Modal>
  )
}

function RenameDialog({ calendar, onClose }: { calendar: Calendar | null; onClose: () => void }) {
  const rename = useRenameCalendar()
  const [name, setName] = useState('')
  const [shown, setShown] = useState<Calendar | null>(null)
  if (calendar && calendar !== shown) {
    setShown(calendar)
    setName(calendarName(calendar))
  }
  const save = () => {
    if (!shown || !name.trim()) return
    rename.mutate({ id: shown.id, name: name.trim() }, { onSuccess: onClose, onError: failed('Could not rename the calendar') })
  }
  return (
    <Modal size="small" open={!!calendar} onOpenChange={next => { if (!next && !rename.isPending) onClose() }}>
      <ModalHeader title="Rename calendar" />
      <ModalBody>
        <TextField
          label="Name"
          value={name}
          error={name.trim() ? undefined : 'A calendar needs a name'}
          disabled={rename.isPending}
          data-modal-start
          onChange={event => setName(event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); save() } }}
        />
      </ModalBody>
      <ModalFooter cancel={{ children: 'Cancel', disabled: rename.isPending }}
        confirm={{ children: 'Save', loading: rename.isPending, disabled: !name.trim(), onClick: save }} />
    </Modal>
  )
}

// Calendars for recordings to be linked to their meetings. Electron holds the
// addresses and fetches them; the list and its events come from the backend.
export function CalendarsCard() {
  const { data: calendars, isError } = useCalendars()
  const now = useMinute()
  const [adding, setAdding] = useState(false)
  const [addingFile, setAddingFile] = useState(false)
  const [refreshing, setRefreshing] = useState<ReadonlySet<string>>(new Set())
  const [renaming, setRenaming] = useState<Calendar | null>(null)
  const [removing, setRemoving] = useState<Calendar | null>(null)
  const [removeShown, setRemoveShown] = useState<Calendar | null>(null)

  const refresh = async (id: string) => {
    setRefreshing(ids => new Set(ids).add(id))
    try {
      await window.electronAPI.refreshCalendars(id)
    } catch (error) {
      failed('Could not update the calendar')(error)
    } finally {
      setRefreshing(ids => { const next = new Set(ids); next.delete(id); return next })
    }
  }

  const addFile = async () => {
    setAddingFile(true)
    try {
      said(await window.electronAPI.addCalendarFile(), 'Could not add the calendar')
    } catch (error) {
      failed('Could not add the calendar')(error)
    } finally {
      setAddingFile(false)
    }
  }

  const replaceFile = async (id: string) => {
    try {
      said(await window.electronAPI.replaceCalendarFile(id), 'Could not replace the file')
    } catch (error) {
      failed('Could not replace the file')(error)
    }
  }

  const remove = async () => {
    if (!removing) return
    try {
      await window.electronAPI.removeCalendar(removing.id)
    } catch (error) {
      failed('Could not remove the calendar')(error)
    }
  }

  return (
    <SectionCard
      title="Calendars"
      description="Sonorus reads the calendars you add here, to link recordings to their meetings. Without a calendar it reads none."
      footer={(
        <Inline gap={2}>
          <Button size="small" icon="link" onClick={() => setAdding(true)}>Add calendar URL</Button>
          <Button size="small" icon="file-text" loading={addingFile} onClick={() => void addFile()}>Add .ics file</Button>
        </Inline>
      )}
    >
      {isError && <p className={styles.quiet}>The transcription service does not answer.</p>}
      {calendars?.length === 0 && <p className={styles.quiet}>No calendars yet.</p>}
      {calendars?.map(calendar => (
        <CalendarRow
          key={calendar.id}
          name={calendarName(calendar)}
          kind={calendar.kind}
          meta={calendarMeta(calendar, now)}
          error={calendar.error}
          refreshing={refreshing.has(calendar.id)}
          onRefresh={() => void refresh(calendar.id)}
          onRename={() => setRenaming(calendar)}
          onReplaceFile={() => void replaceFile(calendar.id)}
          onRemove={() => { setRemoving(calendar); setRemoveShown(calendar) }}
        />
      ))}
      <AddAddressDialog open={adding} onClose={() => setAdding(false)} />
      <RenameDialog calendar={renaming} onClose={() => setRenaming(null)} />
      {removeShown && (
        <ConfirmDialog
         
          open={!!removing}
          prompt={{
            title: `Remove ${calendarName(removeShown)}?`,
            body: 'Its events go from Sonorus. The calendar itself is not changed.',
            confirmLabel: 'Remove',
          }}
          onConfirm={remove}
          onClose={() => setRemoving(null)}
          onExited={() => setRemoveShown(null)}
        />
      )}
    </SectionCard>
  )
}
