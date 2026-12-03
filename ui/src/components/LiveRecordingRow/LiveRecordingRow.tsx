import { cx } from '../../styles/cx'
import live from '../../styles/live.module.css'
import styles from './LiveRecordingRow.module.css'

export type LiveRecordingPhase = 'starting' | 'live' | 'stopping'

interface LiveRecordingRowProps {
  title: string
  phase: LiveRecordingPhase
}

const LABEL: Record<LiveRecordingPhase, string> = { starting: 'Starting', live: 'Recording', stopping: 'Stopping' }

// The recording in progress, as a row of the recordings list: a live dot where a new
// recording has its dot, and the title. Starting and stopping, the dot is still and
// grey. The time and Stop are in the title bar only; the row does nothing yet, but
// answers the pointer as the rows around it do.
export function LiveRecordingRow({ title, phase }: LiveRecordingRowProps) {
  const isLive = phase === 'live'
  return (
    <div className={cx(styles.liveRecordingRow, !isLive && styles.waiting)}>
      <span className={styles.status}>
        <span role="img" aria-label={LABEL[phase]} className={cx(live.liveDot, !isLive && live.waiting)} />
      </span>
      <span className={styles.title}>{title}</span>
    </div>
  )
}
