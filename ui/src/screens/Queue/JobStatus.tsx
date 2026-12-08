import { useState } from 'react'
import { Button } from '../../components/Button/Button'
import { Icon } from '../../components/Icon/Icon'
import { Inline } from '../../components/Inline/Inline'
import { Reveal } from '../../components/Reveal/Reveal'
import { ScrollBar } from '../../components/ScrollBar/ScrollBar'
import { Stack } from '../../components/Stack/Stack'
import { cx } from '../../styles/cx'
import shimmer from '../../styles/shimmer.module.css'
import styles from './JobStatus.module.css'

export interface JobStatusProps {
  status: 'waiting' | 'running' | 'failed'
  // The step, the place in the queue, or what failed.
  statusText: string
  // The running job: how long it has run, after its step.
  elapsed?: string | null
  // What to do about a failure, under its status.
  advice?: string | null
  // The whole error of a failed job, folded under Show log.
  error?: string | null
  // The queue stands still: Resume in place of Pause.
  paused?: boolean
  // Resume or Pause the queue, by paused; a failed job has Retry instead.
  onQueueToggle?: () => void
  onRetry?: () => void
  retrying?: boolean
  // For a story: the log open.
  initialLogOpen?: boolean
}

// Under the header of a recording with a job in the queue, a new file or one
// transcribed again alike: what the job does and, on the same line, the one thing to do about it. The
// rest of the job's actions are in the header's More.
export function JobStatus({
  status, statusText, elapsed, advice, error, paused, onQueueToggle, onRetry, retrying, initialLogOpen = false,
}: JobStatusProps) {
  const [logOpen, setLogOpen] = useState(initialLogOpen)
  const [log, setLog] = useState<HTMLElement | null>(null)
  const hasLog = status === 'failed' && !!error
  // On the line of the status, small to keep to its height.
  const action = status === 'failed'
    ? onRetry && <Button variant="primary" size="small" icon="retry" loading={retrying} onClick={onRetry}>Retry</Button>
    : onQueueToggle && (paused
      ? <Button variant="primary" size="small" icon="play" onClick={onQueueToggle}>Resume</Button>
      : <Button variant="secondary" size="small" icon="pause" onClick={onQueueToggle}>Pause</Button>)
  return (
    <Stack gap={3} align="start" paddingX={6} paddingBottom={4} className={styles.jobStatus}>
      {/* Announced as it changes; the clock (a timer, not announced on every tick) and the log are not. */}
      <Stack gap={1} align="start" role="status">
        <Inline gap={3} wrap>
          <Inline gap={2}>
            <p className={cx(styles.status, status === 'failed' && styles.failed, status === 'running' && shimmer.shimmer)}>{statusText}</p>
            {status === 'running' && elapsed && <span role="timer" className={styles.elapsed}>{elapsed}</span>}
          </Inline>
          {action}
        </Inline>
        {advice && <p className={styles.advice}>{advice}</p>}
      </Stack>
      {hasLog && (
        <Stack align="start" className={styles.logArea}>
          <button type="button" className={styles.logToggle} aria-expanded={logOpen} onClick={() => setLogOpen(open => !open)}>
            {logOpen ? 'Hide log' : 'Show log'}
            <Icon name="chevron-down" size={12} className={cx(styles.chevron, logOpen && styles.up)} />
          </button>
          <Reveal open={logOpen} className={styles.logBox}>
            <Stack paddingTop={2} className={styles.logWrap}>
              <pre ref={setLog} className={styles.log}>{error}</pre>
              <ScrollBar area={log} />
            </Stack>
          </Reveal>
        </Stack>
      )}
    </Stack>
  )
}
