import { useRef, useState, type ReactNode, type UIEvent } from 'react'
import { Button } from '../../components/Button/Button'
import { Icon } from '../../components/Icon/Icon'
import { IconButton } from '../../components/IconButton/IconButton'
import { Inline } from '../../components/Inline/Inline'
import { Menu, MenuAction } from '../../components/Menu/Menu'
import { Reveal } from '../../components/Reveal/Reveal'
import { ScrollBar } from '../../components/ScrollBar/ScrollBar'
import { Stack } from '../../components/Stack/Stack'
import { TranscriptHeader } from '../../components/TranscriptHeader/TranscriptHeader'
import { cx } from '../../styles/cx'
import shimmer from '../../styles/shimmer.module.css'
import { JobStep } from './JobStep'
import { useStickToBottom } from './stick-to-bottom'
import styles from './QueueJobView.module.css'

export interface QueueJobViewProps {
  title: string
  // What a job over a finished recording does, under its title.
  kind?: string | null
  status: 'waiting' | 'running' | 'failed'
  // The step, the place in the queue, or what failed.
  statusText: string
  // The running job: how long it has run, after its step.
  elapsed?: string | null
  // What to do about a failure, under its status.
  advice?: string | null
  // The whole error of a failed job, as the backend gave it: shown on request.
  error?: string | null
  retrying?: boolean
  onRetry?: () => void
  // Without it the job has no settings to change.
  onEdit?: () => void
  onDelete?: () => void
  // The running job: its text so far, under the rest. The view scrolls as a
  // transcript does: once the header has gone, a compact bar stands in for it.
  children?: ReactNode
  // For a story: the log open.
  initialLogOpen?: boolean
}

// The centre of the window for a job picked in the queue, laid out as a transcript's
// header: where a failed job says why once its toast is gone, its log folded as the
// text of a review card is.
export function QueueJobView({ title, kind, status, statusText, elapsed, advice, error, retrying, onRetry, onEdit, onDelete, children, initialLogOpen = false }: QueueJobViewProps) {
  const [logOpen, setLogOpen] = useState(initialLogOpen)
  const [log, setLog] = useState<HTMLElement | null>(null)
  const [scroll, setScroll] = useState<HTMLElement | null>(null)
  const header = useRef<HTMLDivElement>(null)
  const [stuck, setStuck] = useState(false)
  useStickToBottom(scroll)
  const onScroll = (event: UIEvent<HTMLDivElement>) => {
    setStuck(event.currentTarget.scrollTop > (header.current?.offsetHeight ?? 0))
  }
  const hasLog = status === 'failed' && !!error
  const more = (
    <Menu align="end" trigger={<IconButton icon="more" label="More" />}>
      <MenuAction icon="delete" onSelect={onDelete}>Delete from queue</MenuAction>
    </Menu>
  )
  return (
    <div className={styles.queueJobView}>
      <div ref={setScroll} className={styles.scroll} onScroll={onScroll}>
        <Stack gap={4} align="start" paddingX={6} paddingY={4}>
          <Stack ref={header} gap={2} align="stretch" className={styles.header}>
            <div className={styles.topRow}>{more}</div>
            <Stack gap={2} align="start">
              <h1 className={styles.title}>{title}</h1>
              {kind && <p className={styles.kind}>{kind}</p>}
              <Inline gap={2}>
                <p className={cx(styles.status, status === 'failed' && styles.failed, status === 'running' && shimmer.shimmer)}>{statusText}</p>
                {status === 'running' && elapsed && <span className={styles.elapsed}>{elapsed}</span>}
              </Inline>
              {advice && <p className={styles.advice}>{advice}</p>}
            </Stack>
          </Stack>
          {status !== 'running' && (status === 'failed' || onEdit) && (
            <Inline gap={2}>
              {status === 'failed' && <Button variant="primary" icon="retry" loading={retrying} onClick={onRetry}>Retry</Button>}
              {onEdit && <Button variant="secondary" icon="edit" onClick={onEdit}>Transcription settings</Button>}
            </Inline>
          )}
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
          {status === 'running' && children != null && <div className={styles.text}>{children}</div>}
        </Stack>
      </div>
      {stuck && (
        <TranscriptHeader
          sticky
          title={title}
          status={status === 'running' ? <JobStep step={statusText} elapsed={elapsed ?? null} /> : undefined}
          actions={more}
          className={styles.sticky}
        />
      )}
      <ScrollBar area={scroll} />
    </div>
  )
}
