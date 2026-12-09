import { cx } from '../../styles/cx'
import live from '../../styles/live.module.css'
import styles from './LiveRecordingRow.module.css'

export type LiveRecordingPhase = 'starting' | 'live' | 'stopping'

interface LiveRecordingRowProps {
  title: string
  phase: LiveRecordingPhase
  // Its page is open in the centre.
  selected?: boolean
  // Opens its page.
  onClick?: () => void
}

const LABEL: Record<LiveRecordingPhase, string> = { starting: 'Starting', live: 'Recording', stopping: 'Stopping' }

// The recording in progress, as a row of the recordings list: a live dot where a new
// recording has its dot, and the title. Starting and stopping, the dot is still and
// grey. The time and Stop are in the title bar only; a click opens the recording's
// page, as a click on a queued job opens its own.
export function LiveRecordingRow({ title, phase, selected, onClick }: LiveRecordingRowProps) {
  const isLive = phase === 'live'
  return (
    <button
      type="button"
      aria-current={selected ? 'true' : undefined}
      className={cx(styles.liveRecordingRow, !isLive && styles.waiting, selected && styles.selected)}
      onClick={onClick}
    >
      <span className={styles.status}>
        <span role="img" aria-label={LABEL[phase]} className={cx(live.liveDot, !isLive && live.waiting)} />
      </span>
      <span className={styles.title}>{title}</span>
    </button>
  )
}
