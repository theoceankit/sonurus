import { cx } from '../../styles/cx'
import shimmer from '../../styles/shimmer.module.css'
import { Icon } from '../Icon/Icon'
import { Tooltip } from '../Tooltip/Tooltip'
import styles from './QueueStatus.module.css'

export type QueueStatusState = 'running' | 'paused' | 'failed'

interface QueueStatusProps {
  // Working, standing, or holding only failed jobs.
  state: QueueStatusState
  // Every job in the queue; with only failed jobs, how many failed.
  count: number
  // Some job failed while others still run or wait: a red dot.
  hasFailed?: boolean
  // What the queue is doing in full, for the tooltip.
  hint: string
  // Shows the queue: the sidebar opens.
  onOpen: () => void
  // Pause queue while it runs, Resume queue while it is paused.
  onToggle: () => void
  className?: string
}

const failedText = (count: number) => (count === 1 ? '1 transcription failed' : `${count} transcriptions failed`)

// The transcription queue in the title bar, on a plate like the recording's: the
// state and the number of jobs, a red dot for a failed one, and Pause or Resume
// where the recording has Stop. The plate itself opens the queue.
export function QueueStatus({ state, count, hasFailed = false, hint, onOpen, onToggle, className }: QueueStatusProps) {
  const toggle = state === 'running' ? 'Pause queue' : 'Resume queue'
  return (
    <div role="group" aria-label="Queue status" className={cx(styles.queueStatus, className)}>
      <Tooltip text={hint} placement="below">
        <button type="button" aria-label={`Show queue: ${hint}`} className={styles.open} onClick={onOpen}>
          {state === 'failed'
            ? <span className={styles.failed}>{failedText(count)}</span>
            : (
              <>
                {hasFailed && <span className={styles.dot} aria-hidden />}
                <span className={cx(state === 'running' && shimmer.shimmer)}>{state === 'running' ? 'Transcribing' : 'Transcription paused'}</span>
                <span className={styles.count}>{count}</span>
              </>
            )}
        </button>
      </Tooltip>
      {state !== 'failed' && (
        <Tooltip text={toggle} placement="below">
          <button type="button" aria-label={toggle} className={styles.toggle} onClick={onToggle}>
            <Icon name={state === 'running' ? 'pause' : 'play'} size={12} />
          </button>
        </Tooltip>
      )}
    </div>
  )
}
