import { useEffect } from 'react'
import { useJobLiveText, useJobText, useQueue, useTranscripts } from '../../api/queries'
import { PartialTranscript } from '../../components/PartialTranscript/PartialTranscript'
import { formatRecordingDate, languageLabel } from '../Editor/transcript'
import { useJobControls } from './job-controls'
import { TRANSCRIBING_STEP } from './progress'
import { jobTitle } from './queue'
import { QueueJobView } from './QueueJobView'

interface QueueJobPanelProps {
  jobId: string
  // The job left the queue: it was deleted, or it finished.
  onGone: () => void
}

// The centre for a new file picked in the queue, dated as its recording will be: a live
// recording by when it started, an import by when it was added. It follows the job's
// snapshots, so a retried job turns from failed to waiting here too. A live recording's
// job shows the text its light pass made: alone while the job waits or failed, and
// dimmed after the full pass's text while that runs.
export function QueueJobPanel({ jobId, onGone }: QueueJobPanelProps) {
  const { data: snapshot } = useQueue()
  const recordings = useTranscripts().data
  const job = snapshot?.jobs.find(j => j.id === jobId) ?? null
  const running = !!snapshot && snapshot.running_job_id === jobId
  const text = useJobText(running ? jobId : null)
  const liveText = useJobLiveText(job)
  const controls = useJobControls(job)

  useEffect(() => {
    if (snapshot && !job) onGone()
  }, [snapshot, job, onGone])

  return (
    <>
      {job && controls.status && (
        <QueueJobView
          title={jobTitle(job, recordings)}
          date={formatRecordingDate(job.started_at ?? job.created_at)}
          language={languageLabel(job.language)}
          job={controls.status}
          menu={controls.menu}
        >
          {running
            ? <PartialTranscript pieces={text} tail={liveText} pending={snapshot.step === TRANSCRIBING_STEP} />
            : liveText.length > 0 && <PartialTranscript pieces={liveText} />}
        </QueueJobView>
      )}
      {controls.dialogs}
    </>
  )
}
