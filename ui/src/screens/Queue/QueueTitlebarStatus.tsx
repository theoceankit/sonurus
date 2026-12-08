import { useEffect, useRef, useState, type ComponentProps } from 'react'
import { useQueue, useQueueControl, useTranscripts } from '../../api/queries'
import { QueueStatus } from '../../components/QueueStatus/QueueStatus'
import { useRecording } from '../../recording/RecordingProvider'
import { cx } from '../../styles/cx'
import { refused } from './queue-toasts'
import { queueBadge, queueToggle } from './queue'
import styles from './QueueTitlebarStatus.module.css'

interface QueueTitlebarStatusProps {
  // While the sidebar, and the queue in it, is out of sight.
  shown: boolean
  // Opens the sidebar.
  onOpen: () => void
}

// The queue in the title bar while the sidebar is closed. A recording pauses the
// queue and has its own control there, so the queue gives way to it.
export function QueueTitlebarStatus({ shown, onOpen }: QueueTitlebarStatusProps) {
  const { data: snapshot } = useQueue()
  const recordings = useTranscripts().data
  const control = useQueueControl()
  const recording = useRecording().phase !== 'idle'
  const badge = shown && !recording ? queueBadge(snapshot, recordings) : null
  const active = badge !== null

  // It goes away as it came, still showing how it was last, and stays until its
  // animations have finished.
  const last = useRef<ComponentProps<typeof QueueStatus> | null>(null)
  const [leaving, setLeaving] = useState(false)
  const [wasActive, setWasActive] = useState(active)
  if (active !== wasActive) {
    setWasActive(active)
    setLeaving(!active && last.current !== null)
  }
  const room = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!leaving) return
    let gone = false
    const animations = room.current?.getAnimations?.() ?? []
    // A cancelled animation, as when it comes back at once, also ends it.
    Promise.allSettled(animations.map(a => a.finished)).then(() => { if (!gone) setLeaving(false) })
    return () => { gone = true }
  }, [leaving])

  if (badge && snapshot) {
    const toggle = queueToggle(snapshot)
    last.current = {
      state: badge.state,
      count: badge.state === 'failed' ? badge.failed : badge.count,
      hasFailed: badge.state !== 'failed' && badge.failed > 0,
      hint: badge.hint,
      onOpen,
      onToggle: () => control.mutate(toggle.action, { onError: refused }),
    }
  }
  if (!active && !leaving) return null
  return (
    <span ref={room} className={cx(styles.room, leaving ? styles.disappear : styles.appear)} inert={leaving || undefined}>
      <QueueStatus {...last.current!} />
    </span>
  )
}
