import { useState, type ReactNode } from 'react'
import { useQueue, useQueueControl, useRetryQueueJob, useTranscripts } from '../../api/queries'
import type { QueueJob } from '../../api/types'
import { MenuAction } from '../../components/Menu/Menu'
import { useLingering } from '../../presence'
import { DeleteJobDialog } from './DeleteJobDialog'
import { EditJobDialog } from './EditJobDialog'
import { canEditJob } from './job-settings'
import type { JobStatusProps } from './JobStatus'
import { elapsedText, useElapsed } from './progress'
import { jobAdvice, jobStatusText, jobTitle, queueToggle } from './queue'
import { refused } from './queue-toasts'

export interface JobControls {
  // What JobStatus shows and does, under the header; null without a job or before
  // the queue has come.
  status: JobStatusProps | null
  // The job's items in the header's More: Transcription settings, Remove from queue.
  menu: ReactNode
  // Their dialogs, to render always: Remove's stays on its way out once the job is gone.
  dialogs: ReactNode
}

// Everything a job's screen needs, the same for a new file and a recording transcribed
// again or getting its speakers: its status, its one action, its menu and dialogs.
export function useJobControls(job: QueueJob | null): JobControls {
  const { data: snapshot } = useQueue()
  const control = useQueueControl()
  const retry = useRetryQueueJob()
  const recordings = useTranscripts().data
  const [editing, setEditing] = useState<QueueJob | null>(null)
  const [toDelete, setToDelete] = useState<QueueJob | null>(null)
  const deleteDialog = useLingering(toDelete)
  const running = !!snapshot && !!job && snapshot.running_job_id === job.id
  const elapsed = useElapsed(running ? snapshot.progress : null)

  const dialogs = (
    <>
      <EditJobDialog job={editing} onClose={() => setEditing(null)} />
      {deleteDialog.value && (
        <DeleteJobDialog
          key={deleteDialog.key}
          jobs={[deleteDialog.value]}
          title={jobTitle(deleteDialog.value, recordings)}
          open={deleteDialog.open}
          onClose={() => setToDelete(null)}
          onExited={deleteDialog.exited}
        />
      )}
    </>
  )
  if (!snapshot || !job) return { status: null, menu: null, dialogs }

  const toggle = queueToggle(snapshot)
  return {
    status: {
      status: job.status,
      statusText: jobStatusText(job, snapshot),
      elapsed: elapsed === null ? null : elapsedText(elapsed),
      advice: jobAdvice(job),
      error: job.error,
      paused: snapshot.paused,
      onQueueToggle: () => control.mutate(toggle.action, { onError: refused }),
      onRetry: () => retry.mutate(job.id, { onError: refused }),
      retrying: retry.isPending,
    },
    menu: (
      <>
        {canEditJob(job) && <MenuAction icon="edit" onSelect={() => setEditing(job)}>Transcription settings</MenuAction>}
        <MenuAction icon="close" onSelect={() => setToDelete(job)}>Remove from queue</MenuAction>
      </>
    ),
    dialogs,
  }
}
