import type { ComponentPropsWithRef } from 'react'
import { cx } from '../../styles/cx'
import live from '../../styles/live.module.css'
import { Tooltip } from '../Tooltip/Tooltip'
import styles from './LiveRecordingRow.module.css'

export type LiveRecordingPhase = 'starting' | 'live' | 'stopping'

// The rest are props of the button, such as those a menu around it gives its trigger.
type LiveRecordingRowProps = Omit<ComponentPropsWithRef<'button'>, 'title' | 'children'> & {
  title: string
  phase: LiveRecordingPhase
  // Its page is open in the centre.
  selected?: boolean
  // Opens its page.
  onClick?: () => void
  // Its menu is open: the row stays as under the pointer.
  menuOpen?: boolean
}

const LABEL: Record<LiveRecordingPhase, string> = { starting: 'Starting', live: 'Recording', stopping: 'Stopping' }

// The recording in progress, as a row of the recordings list: a live dot where a new
// recording has its dot, and the title. Starting and stopping, the dot is still and
// grey. The time and Stop are in the title bar only; a click opens the recording's
// page, as a click on a queued job opens its own; a right click opens its menu.
export function LiveRecordingRow({ title, phase, selected, menuOpen, onClick, className, ...props }: LiveRecordingRowProps) {
  const isLive = phase === 'live'
  return (
    <Tooltip text={title} whenCut>
      <button
        type="button"
        aria-current={selected ? 'true' : undefined}
        className={cx(styles.liveRecordingRow, !isLive && styles.waiting, selected && styles.selected, menuOpen && styles.menuOpen, className)}
        onClick={onClick}
        {...props}
      >
        <span className={styles.status}>
          <span role="img" aria-label={LABEL[phase]} className={cx(live.liveDot, !isLive && live.waiting)} />
        </span>
        <span className={styles.title}>{title}</span>
      </button>
    </Tooltip>
  )
}
