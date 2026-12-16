import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react'
import { useQueue, useQueueControl, useReorderQueue, useRetryQueueJob, useTranscripts } from '../../api/queries'
import type { QueueJob, QueueSnapshot } from '../../api/types'
import { IconButton } from '../../components/IconButton/IconButton'
import { Menu, MenuAction } from '../../components/Menu/Menu'
import type { SidebarSlotState } from '../../components/Sidebar/Sidebar'
import { QueueRow } from '../../components/QueueRow/QueueRow'
import { remainingShort, remainingSpoken } from './progress'
import { Tooltip } from '../../components/Tooltip/Tooltip'
import { useLingering } from '../../presence'
import { DeleteJobDialog } from './DeleteJobDialog'
import { EditJobDialog } from './EditJobDialog'
import { canEditJob } from './job-settings'
import { refused } from './queue-toasts'
import { dropPlace, moveId, reorderIds, type DropPlace } from '../../reorder'
import { applyOrder, jobTitle, pausedJobId, queueStateLabel, queueToggle } from './queue'

// What a dragged row carries. A drag without it, such as files from outside, is
// not a row's: the window's drop zone takes files only.
export const JOB_DRAG_TYPE = 'application/x-sonorus-job'

const carriesJob = (event: DragEvent) => Array.from(event.dataTransfer.types).includes(JOB_DRAG_TYPE)
const inActions = (target: EventTarget) => !!(target as HTMLElement).closest('[data-row-actions]')

interface QueueRowsOptions {
  // The job shown in the centre, if any.
  selectedJobId?: string | null
  onSelectJob?: (jobId: string) => void
}

export interface QueueRows {
  // The jobs in the order shown: the queue's, or one sent and not answered yet, or as it
  // was when a drag began.
  jobs: readonly QueueJob[]
  // The row of a job, to stand in the list of recordings where placeJobs() puts it: with
  // the list's state of it, whether it is selected and which jobs its menu is for.
  rowOf: (job: QueueJob, state?: SidebarSlotState) => ReactNode
  // Its dialogs, rendered once beside the list.
  dialogs: ReactNode
}

// Only a new file's job moves in the queue from the list: it stands with the others at
// the top of This week. A job over a finished recording is in the recording's place.
const movable = (job: QueueJob) => job.transcript_id === null

// The jobs of the transcription queue as rows of the list of recordings, with their
// buttons, menu, dialogs and order. Snapshots come from WS /ws/queue (useQueueEventsSync in App).
export function useQueueRows({ selectedJobId = null, onSelectJob }: QueueRowsOptions = {}): QueueRows {
  const { data: live } = useQueue()
  const control = useQueueControl()
  const reorder = useReorderQueue()
  const retry = useRetryQueueJob()
  const recordings = useTranscripts().data
  const [editing, setEditing] = useState<QueueJob | null>(null)
  const [toDelete, setToDelete] = useState<QueueJob[] | null>(null)
  // The row whose menu is open: from its More button, or by a right click on the row.
  const [menuOf, setMenuOf] = useState<string | null>(null)
  const deleteDialog = useLingering(toDelete)

  // While a row is dragged the queue stays as it was when the drag began, so the
  // row under the pointer does not move away; the latest one shows after the drop.
  const [drag, setDrag] = useState<{ id: string; frozen: QueueSnapshot } | null>(null)
  const [dropAt, setDropAt] = useState<{ id: string; place: DropPlace } | null>(null)
  // An order sent and not answered yet: shown over the snapshots until the answer.
  const [pendingOrder, setPendingOrder] = useState<readonly string[] | null>(null)

  // A row moved from the keyboard keeps the focus once the new order is shown.
  const rows = useRef(new Map<string, HTMLDivElement>())
  const refocus = useRef<string | null>(null)
  const snapshot = drag?.frozen ?? live
  const jobs = useMemo(() => (snapshot ? applyOrder(snapshot.jobs, pendingOrder) : []), [snapshot, pendingOrder])
  useEffect(() => {
    if (!refocus.current) return
    const button = rows.current.get(refocus.current)?.querySelector('button')
    if (button && document.activeElement !== button) button.focus()
  }, [jobs])

  // The dialogs stay for their way out when the last job goes.
  const dialogs = (
    <>
      <EditJobDialog job={editing} onClose={() => setEditing(null)} />
      {deleteDialog.value && (
        <DeleteJobDialog
          key={deleteDialog.key}
          jobs={deleteDialog.value}
          runningJobId={live?.running_job_id ?? null}
          title={jobTitle(deleteDialog.value[0], recordings)}
          open={deleteDialog.open}
          onClose={() => setToDelete(null)}
          onExited={deleteDialog.exited}
        />
      )}
    </>
  )
  if (!snapshot) return { jobs, rowOf: () => null, dialogs }

  // The order as the user sees it: a move builds on one not answered yet.
  const ids = () => applyOrder((live ?? snapshot).jobs, pendingOrder).map(job => job.id)
  const sendOrder = (order: string[] | null, focused?: string) => {
    if (!order || order.every((id, i) => id === ids()[i])) return
    refocus.current = focused ?? null
    setPendingOrder(order)
    reorder.mutate(order, {
      onError: refused,
      onSettled: () => {
        // A later move keeps its own order.
        setPendingOrder(current => (current === order ? null : current))
        setTimeout(() => { refocus.current = null })
      },
    })
  }

  const toggle = queueToggle(snapshot)
  const paused = pausedJobId(snapshot)
  // A step up or down passes over the jobs that do not move from the list.
  const movableIds = () => ids().filter(id => jobs.some(job => job.id === id && movable(job)))

  const keyDown = (job: QueueJob) => (event: KeyboardEvent<HTMLDivElement>) => {
    if (inActions(event.target) || !event.altKey) return
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
    event.preventDefault()
    sendOrder(moveId(ids(), job.id, event.key === 'ArrowUp' ? -1 : 1, movableIds()), job.id)
  }

  const dragProps = (job: QueueJob) => ({
    draggable: true,
    onDragStart: (event: DragEvent<HTMLDivElement>) => {
      // A drag that starts on a button at the end of the row is a click that slipped.
      if (inActions(event.target)) return event.preventDefault()
      event.dataTransfer.setData(JOB_DRAG_TYPE, job.id)
      event.dataTransfer.effectAllowed = 'move'
      setDrag({ id: job.id, frozen: snapshot })
    },
    onDragOver: (event: DragEvent<HTMLDivElement>) => {
      if (!carriesJob(event)) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
      const place = dropPlace(event.currentTarget.getBoundingClientRect(), event.clientY)
      const next = drag?.id === job.id ? null : { id: job.id, place }
      if (next?.id !== dropAt?.id || next?.place !== dropAt?.place) setDropAt(next)
    },
    onDragLeave: (event: DragEvent<HTMLDivElement>) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null) && dropAt?.id === job.id) setDropAt(null)
    },
    onDrop: (event: DragEvent<HTMLDivElement>) => {
      if (!carriesJob(event)) return
      event.preventDefault()
      const dragged = event.dataTransfer.getData(JOB_DRAG_TYPE)
      sendOrder(reorderIds(ids(), dragged, job.id, dropPlace(event.currentTarget.getBoundingClientRect(), event.clientY)))
      setDropAt(null)
    },
    onDragEnd: () => {
      setDrag(null)
      setDropAt(null)
    },
  })

  const rowOf = (job: QueueJob, state?: SidebarSlotState) => {
    // The jobs the menu is for: the selected ones when this is one of them, in the list's order.
    const targets = (state?.menuFor ?? [job.id]).flatMap(id => jobs.find(other => other.id === id) ?? [])
    const several = targets.length > 1
    return (
      <QueueRow
        ref={element => {
          if (element) rows.current.set(job.id, element)
          else rows.current.delete(job.id)
        }}
        keyShortcuts={movable(job) ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
        title={jobTitle(job, recordings)}
        status={job.status}
        meta={job.id === snapshot.running_job_id ? remainingShort(snapshot.progress?.remaining) : null}
        metaLabel={job.id === snapshot.running_job_id ? remainingSpoken(snapshot.progress?.remaining) : null}
        paused={job.id === paused ? queueStateLabel(snapshot) : null}
        current={job.id === selectedJobId}
        selected={state?.selected}
        onClick={() => onSelectJob?.(job.id)}
        actions={<>
          {job.status === 'failed' && (
            <Tooltip text="Retry" placement="below">
              <IconButton
                variant="ghost"
                size="xs"
                icon="retry"
                label="Retry"
                disabled={retry.isPending && retry.variables === job.id}
                onClick={() => retry.mutate(job.id, { onError: refused })}
              />
            </Tooltip>
          )}
          <Menu
            align="end"
            open={menuOf === job.id}
            onOpenChange={open => setMenuOf(open ? job.id : null)}
            trigger={<IconButton variant="ghost" size="xs" icon="more" label="More" />}
          >
            <MenuAction icon={toggle.icon} onSelect={() => control.mutate(toggle.action, { onError: refused })}>{toggle.label}</MenuAction>
            {several
              ? <MenuAction icon="edit" disabled>Transcription settings</MenuAction>
              : canEditJob(job) && <MenuAction icon="edit" onSelect={() => setEditing(job)}>Transcription settings</MenuAction>}
            <MenuAction icon="close" onSelect={() => setToDelete(several ? targets : [job])}>
              {several ? `Remove ${targets.length} from queue` : 'Remove from queue'}
            </MenuAction>
          </Menu>
        </>}
        drop={dropAt?.id === job.id ? dropAt.place : null}
        dragging={drag?.id === job.id}
        onKeyDown={movable(job) ? keyDown(job) : undefined}
        onContextMenu={event => {
          event.preventDefault()
          setMenuOf(job.id)
        }}
        {...(movable(job) ? dragProps(job) : {})}
      />
    )
  }

  return { jobs, rowOf, dialogs }
}
