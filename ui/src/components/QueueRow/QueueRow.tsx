import { useState, type ComponentPropsWithRef, type FocusEvent, type MouseEventHandler, type PointerEvent, type ReactNode } from 'react'
import { cx } from '../../styles/cx'
import shimmer from '../../styles/shimmer.module.css'
import { isCut, Tooltip } from '../Tooltip/Tooltip'
import styles from './QueueRow.module.css'

export type QueueRowStatus = 'waiting' | 'running' | 'failed'

interface QueueRowProps extends Omit<ComponentPropsWithRef<'div'>, 'title' | 'children' | 'onClick'> {
  title: string
  status: QueueRowStatus
  // Buttons at the end of the row while the pointer is over it, the focus is in it
  // or a menu of theirs is open.
  actions?: ReactNode
  // The job open in the centre.
  current?: boolean
  // Among the rows selected in the list; the open one is, unless the user took it out.
  // Left out, the row is not one to select and says nothing of it.
  selected?: boolean
  onClick?: MouseEventHandler<HTMLButtonElement>
  // While a row is dragged over this one: where it would land.
  drop?: 'before' | 'after' | null
  dragging?: boolean
  // Keys that act on the row, such as moving it: on its button, which takes the focus.
  keyShortcuts?: string
  // At the end of the running job's row: about how long it has left. Gives way to the
  // buttons.
  meta?: string | null
  // What a screen reader says for it, after the state; without it, the meta as shown.
  metaLabel?: string | null
  // While the queue is paused, on the job whose turn it is: why it stands (Paused,
  // Paused while recording). A grey dot that stands for the state, and a tooltip over
  // the row that says it.
  paused?: string | null
}

// What a screen reader says of each state; a waiting row shows nothing for it.
const STATUS_LABEL: Record<QueueRowStatus, string> = { waiting: 'Waiting', running: 'Transcribing', failed: 'Failed' }

// A job of the transcription queue, as a row of the recordings list: the same height,
// title and status slot. Jobs not transcribed, waiting or failed, are paler; a
// glint now and then crosses the title of the running job; a failed one has a red dot,
// and the one whose turn it is a grey dot while the queue is paused.
export function QueueRow({ title, status, actions, current, selected, onClick, drop, dragging, keyShortcuts, meta, metaLabel, paused, className, ...props }: QueueRowProps) {
  const state = paused && status !== 'failed' ? paused : STATUS_LABEL[status]
  // The time left is said with the state, so the row's name starts with what it is.
  const label = meta ? `${state}, ${metaLabel ?? meta}` : state
  const dot = status === 'failed' ? styles.dot : paused ? cx(styles.dot, styles.pausedDot) : undefined
  // A paused row says why in its tooltip, with the title before it while the title is
  // cut; whether it is, is read as the pointer or the focus comes to the row.
  const [cut, setCut] = useState(false)
  const pausedRow = Boolean(paused && status !== 'failed')
  const measure = (event: PointerEvent<HTMLElement> | FocusEvent<HTMLElement>) => { if (pausedRow) setCut(isCut(event.currentTarget)) }
  // The tooltip is on the main button, so it comes over the whole row but its
  // buttons; a paused row has no Retry, the one of them with a tooltip.
  const row = (
    <button type="button" aria-keyshortcuts={keyShortcuts} aria-current={current ? 'true' : undefined} aria-pressed={selected === undefined ? undefined : selected} className={styles.row} onClick={onClick} onPointerEnter={measure} onFocus={measure}>
      <span className={styles.status}>
        <span role="img" aria-label={label} className={dot} />
      </span>
      <span className={cx(styles.title, status !== 'running' && styles.pale, status === 'running' && shimmer.shimmer)}>{title}</span>
      {meta && <span className={styles.meta} aria-hidden>{meta}</span>}
    </button>
  )
  return (
    <div
      className={cx(styles.queueRow, current && styles.current, selected && styles.selected, dragging && styles.dragging, className)}
      {...props}
    >
      {drop && <span className={styles.dropLine} data-place={drop} aria-hidden />}
      {pausedRow
        ? <Tooltip key="paused" text={cut ? `${title} (${paused})` : paused!}>{row}</Tooltip>
        : <Tooltip key="title" text={title} whenCut>{row}</Tooltip>}
      {actions != null && <span className={styles.actions} data-row-actions>{actions}</span>}
    </div>
  )
}
