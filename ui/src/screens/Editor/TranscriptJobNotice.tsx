import type { QueueJob } from '../../api/types'
import { Button } from '../../components/Button/Button'
import { Inline } from '../../components/Inline/Inline'
import { cx } from '../../styles/cx'
import styles from './TranscriptJobNotice.module.css'

// What the job of a recording is doing, for the line over its transcript.
export function jobNoticeText(job: Pick<QueueJob, 'kind' | 'status'>): string {
  const again = job.kind === 'transcribe_again'
  if (job.status === 'running') return again ? 'Transcribing again…' : 'Identifying speakers…'
  if (job.status === 'failed') return again ? 'Transcribing again failed' : 'Identifying speakers failed'
  return again ? 'Waiting in the queue to be transcribed again' : 'Waiting in the queue to identify speakers'
}

interface TranscriptJobNoticeProps {
  job: Pick<QueueJob, 'kind' | 'status'>
  onShowJob?: () => void
}

// Over the transcript of a recording with a job in the queue: its text and speakers
// stay as they are until the job replaces them. After a failure they can be changed.
export function TranscriptJobNotice({ job, onShowJob }: TranscriptJobNoticeProps) {
  return (
    <Inline gap={3} justify="between" role="status" className={styles.notice}>
      <div className={styles.text}>
        <p className={cx(styles.what, job.status === 'failed' && styles.failed)}>{jobNoticeText(job)}</p>
        <p className={styles.why}>
          {job.status === 'failed'
            ? 'The recording is as it was. Retry or delete the job in the queue.'
            : 'The text and speakers can be changed once the recording leaves the queue.'}
        </p>
      </div>
      {onShowJob && <Button variant="ghost" size="small" onClick={onShowJob}>Show in queue</Button>}
    </Inline>
  )
}
