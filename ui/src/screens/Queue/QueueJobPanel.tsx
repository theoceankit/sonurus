import { useEffect, useState } from 'react'
import { useJobText, useQueue, useRetryQueueJob, useTranscripts } from '../../api/queries'
import type { QueueJob } from '../../api/types'
import { PartialTranscript } from '../../components/PartialTranscript/PartialTranscript'
import { formatClock } from '../../media/timeline'
import { useLingering } from '../../presence'
import { DeleteJobDialog } from './DeleteJobDialog'
import { EditJobDialog } from './EditJobDialog'
import { canEditJob } from './job-settings'
import { TRANSCRIBING_STEP, useElapsed } from './progress'
import { jobAdvice, jobKindLabel, jobStatusText, jobTitle } from './queue'
import { QueueJobView } from './QueueJobView'
import { refused } from './queue-toasts'

interface QueueJobPanelProps {
  jobId: string
  // The job left the queue: it was deleted, or it finished.
  onGone: () => void
}

// The centre for a job picked in the queue. It follows the job's snapshots, so a
// retried job turns from failed to waiting here too.
export function QueueJobPanel({ jobId, onGone }: QueueJobPanelProps) {
  const { data: snapshot } = useQueue()
  const retry = useRetryQueueJob()
  const recordings = useTranscripts().data
  const [editing, setEditing] = useState<QueueJob | null>(null)
  const [toDelete, setToDelete] = useState<QueueJob | null>(null)
  const deleteDialog = useLingering(toDelete)
  const job = snapshot?.jobs.find(j => j.id === jobId) ?? null
  const running = !!snapshot && snapshot.running_job_id === jobId
  const elapsed = useElapsed(running ? snapshot.progress : null)
  const text = useJobText(running ? jobId : null)

  useEffect(() => {
    if (snapshot && !job) onGone()
  }, [snapshot, job, onGone])

  return (
    <>
      {snapshot && job && (
        <QueueJobView
          title={jobTitle(job, recordings)}
          kind={jobKindLabel(job)}
          status={job.status}
          statusText={jobStatusText(job, snapshot)}
          advice={jobAdvice(job)}
          error={job.error}
          retrying={retry.isPending}
          onRetry={() => retry.mutate(job.id, { onError: refused })}
          onEdit={canEditJob(job) ? () => setEditing(job) : undefined}
          onDelete={() => setToDelete(job)}
          elapsed={elapsed === null ? null : formatClock(Math.floor(elapsed))}
        >
          {running && <PartialTranscript pieces={text} pending={snapshot.step === TRANSCRIBING_STEP} />}
        </QueueJobView>
      )}
      <EditJobDialog job={editing} onClose={() => setEditing(null)} />
      {deleteDialog.value && (
        <DeleteJobDialog
          key={deleteDialog.key}
          job={deleteDialog.value}
          title={jobTitle(deleteDialog.value, recordings)}
          open={deleteDialog.open}
          onClose={() => setToDelete(null)}
          onExited={deleteDialog.exited}
        />
      )}
    </>
  )
}
