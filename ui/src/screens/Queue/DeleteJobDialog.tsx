import { useDeleteQueueJob, useDeleteQueueJobs } from '../../api/queries'
import type { QueueJob } from '../../api/types'
import { ApiError } from '../../api/client'
import { Modal } from '../../components/Modal/Modal'
import { ModalBody } from '../../components/ModalBody/ModalBody'
import { ModalFooter } from '../../components/ModalFooter/ModalFooter'
import { ModalHeader } from '../../components/ModalHeader/ModalHeader'
import { toast } from '../../components/Toast/toast-store'
import { deleteJobsPrompt } from './queue'

interface DeleteJobDialogProps {
  // One job, or several selected in the list, in its order.
  jobs: readonly QueueJob[]
  // The job that runs now, if any: the question says it stops.
  runningJobId?: string | null
  // The title one job shows: a job over a finished recording follows the recording's.
  title?: string
  open: boolean
  onClose: () => void
  onExited: () => void
}

// The confirmation of Remove from queue. One job goes with DELETE, several in one request;
// a job already gone (it finished meanwhile) counts as deleted.
export function DeleteJobDialog({ jobs, runningJobId = null, title, open, onClose, onExited }: DeleteJobDialogProps) {
  const one = useDeleteQueueJob()
  const several = useDeleteQueueJobs()
  const prompt = deleteJobsPrompt(jobs, runningJobId, title)

  const confirm = async () => {
    try {
      if (jobs.length === 1) await one.mutateAsync(jobs[0].id)
      else await several.mutateAsync(jobs.map(job => job.id))
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 404)) {
        toast({ message: `Could not remove: ${(error as Error).message}`, type: 'error' })
      }
    }
    onClose()
  }

  return (
    <Modal type="danger" open={open} onExited={onExited} onOpenChange={next => { if (!next) onClose() }}>
      <ModalHeader title={prompt.title} />
      <ModalBody><div>{prompt.body}</div></ModalBody>
      <ModalFooter confirm={{ children: 'Remove', loading: one.isPending || several.isPending, onClick: () => void confirm() }} />
    </Modal>
  )
}
