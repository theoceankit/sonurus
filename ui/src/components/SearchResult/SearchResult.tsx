import { Children, useId, type ComponentPropsWithRef, type ReactNode } from 'react'
import { cx } from '../../styles/cx'
import { Badge } from '../Badge/Badge'
import styles from './SearchResult.module.css'

type SearchResultProps = Omit<ComponentPropsWithRef<'div'>, 'title'> & {
  title: string
  date: string
  duration: string
  // All the matches in the recording; the hits shown are the first of them.
  hitCount: number
  // The SearchHit rows.
  children: ReactNode
}

// One recording in the results of a search: its title, date and length over the
// first matches in it, title first, then the transcript, then the note.
export function SearchResult({ title, date, duration, hitCount, children, className, ...props }: SearchResultProps) {
  const titleId = useId()
  const shown = Children.toArray(children).length
  const more = hitCount - shown
  return (
    <div role="group" aria-labelledby={titleId} className={cx(styles.searchResult, className)} {...props}>
      <div className={styles.header}>
        <span id={titleId} className={styles.title}>{title}</span>
        <Badge variant="count" aria-label={`${hitCount} ${hitCount === 1 ? 'match' : 'matches'}`}>{hitCount}</Badge>
        <span className={styles.spacer} />
        <span className={styles.meta}>{date}</span>
        <span className={styles.meta}>{duration}</span>
      </div>
      {children}
      {more > 0 && <span className={styles.more}>{more} more {more === 1 ? 'match' : 'matches'} in this recording</span>}
    </div>
  )
}
