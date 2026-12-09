import { useRef, useState, type ReactNode, type UIEvent } from 'react'
import { ScrollBar } from '../../components/ScrollBar/ScrollBar'
import { TranscriptHeader } from '../../components/TranscriptHeader/TranscriptHeader'
import { JobStatus, type JobStatusProps } from './JobStatus'
import { JobStep } from './JobStep'
import { useStickToBottom } from './stick-to-bottom'
import styles from './QueueJobView.module.css'

export interface QueueJobViewProps {
  title: string
  // When the file was added, as formatRecordingDate() gives it.
  date?: string
  // The language picked for the job; none when it is detected from the audio.
  language?: string
  job: JobStatusProps
  // The job's items for the header's More.
  menu?: ReactNode
  // The job's text so far, under the rest: the running job's, or what a live recording
  // made of itself while it recorded. The view scrolls as a
  // transcript does: once the header has gone, a compact bar stands in for it.
  children?: ReactNode
}

// The centre for a new file in the queue: the screen of a recording before it has a
// transcript, its header and the job's status under it as a recording with a job has.
export function QueueJobView({ title, date, language, job, menu, children }: QueueJobViewProps) {
  const [scroll, setScroll] = useState<HTMLElement | null>(null)
  const top = useRef<HTMLDivElement>(null)
  const [stuck, setStuck] = useState(false)
  useStickToBottom(scroll)
  const onScroll = (event: UIEvent<HTMLDivElement>) => {
    setStuck(event.currentTarget.scrollTop > (top.current?.offsetHeight ?? 0))
  }
  const running = job.status === 'running'
  return (
    <div className={styles.queueJobView}>
      <div ref={setScroll} className={styles.scroll} onScroll={onScroll}>
        <div ref={top}>
          <TranscriptHeader title={title} date={date} language={language} jobMenu={menu} inQueue />
          <JobStatus {...job} />
        </div>
        {children != null && <div className={styles.text}>{children}</div>}
      </div>
      {stuck && (
        <TranscriptHeader
          sticky
          title={title}
          status={running ? <JobStep step={job.statusText} elapsed={job.elapsed ?? null} /> : undefined}
          jobMenu={menu}
          inQueue
          className={styles.sticky}
        />
      )}
      <ScrollBar area={scroll} />
    </div>
  )
}
