import type { ComponentPropsWithRef, ReactNode } from 'react'
import { cx } from '../../styles/cx'
import { Avatar, avatarOf, type LabelledSpeaker } from '../Avatar/Avatar'
import { Icon } from '../Icon/Icon'
import { Tooltip } from '../Tooltip/Tooltip'
import styles from './SearchHit.module.css'

export type SearchHitKind = 'title' | 'segment' | 'note'

type SearchHitProps = Omit<ComponentPropsWithRef<'div'>, 'children'> & {
  kind: SearchHitKind
  snippet: string
  // [start, end) of each match in the snippet.
  highlights: readonly (readonly number[])[]
  // A segment's speaker and the time it starts at.
  speaker?: LabelledSpeaker
  time?: string
  // Under the arrow keys or the pointer.
  active?: boolean
}

// The snippet with its matches marked. Ranges out of order or past the text are
// taken as far as they go.
export function markMatches(snippet: string, highlights: readonly (readonly number[])[]): ReactNode[] {
  const parts: ReactNode[] = []
  let at = 0
  for (const [start, end] of [...highlights].sort((a, b) => a[0] - b[0])) {
    const from = Math.max(start, at)
    const to = Math.min(end, snippet.length)
    if (to <= from) continue
    if (from > at) parts.push(snippet.slice(at, from))
    parts.push(<mark key={from} className={styles.match}>{snippet.slice(from, to)}</mark>)
    at = to
  }
  if (at < snippet.length) parts.push(snippet.slice(at))
  return parts
}

const PLACES: Record<Exclude<SearchHitKind, 'segment'>, { icon: 'waveform' | 'edit'; label: string }> = {
  title: { icon: 'waveform', label: 'Title' },
  note: { icon: 'edit', label: 'Note' },
}

// One match in the results of a search: who said it and when, or where in the
// recording it is, over the text around it. An option of the results' listbox.
export function SearchHit({ kind, snippet, highlights, speaker, time, active, className, ...props }: SearchHitProps) {
  const place = kind === 'segment' ? null : PLACES[kind]
  return (
    <div
      role="option"
      aria-selected={active ?? false}
      className={cx(styles.searchHit, active && styles.active, className)}
      {...props}
    >
      <span className={styles.lead}>
        {place
          ? <Icon name={place.icon} size={12} />
          : speaker && <Avatar size="small" {...avatarOf(speaker)} aria-hidden />}
      </span>
      <span className={styles.body}>
        <span className={styles.where}>
          <Tooltip text={(place ? place.label : speaker?.name) ?? ''} whenCut><span className={styles.who}>{place ? place.label : speaker?.name}</span></Tooltip>
          {time && <span className={styles.time}>{time}</span>}
        </span>
        <span className={styles.snippet}>{markMatches(snippet, highlights)}</span>
      </span>
    </div>
  )
}
