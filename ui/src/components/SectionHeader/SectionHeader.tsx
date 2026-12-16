import type { ComponentPropsWithRef, ReactNode } from 'react'
import { cx } from '../../styles/cx'
import { Icon } from '../Icon/Icon'
import styles from './SectionHeader.module.css'

type SectionHeaderProps = Omit<ComponentPropsWithRef<'div'>, 'title' | 'children'> & { title: string } & (
  // The trailing slot holds a short text or a Ghost Small IconButton, never both.
  | { meta?: string; action?: never }
  | { meta?: never; action?: ReactNode }
) & (
  // With onExpandedChange the whole header is a button that folds what is under it,
  // with a chevron before the title; it holds no action then.
  | { expanded?: never; onExpandedChange?: never }
  | { expanded: boolean; onExpandedChange: (expanded: boolean) => void; action?: never }
)

export function SectionHeader({ title, meta, action, expanded, onExpandedChange, className, ...props }: SectionHeaderProps) {
  if (onExpandedChange) {
    return (
      <div className={cx(styles.sectionHeader, styles.foldable, className)} {...props}>
        <button
          type="button"
          className={styles.fold}
          aria-expanded={expanded}
          aria-label={meta === undefined ? undefined : `${title} ${meta}`}
          onClick={() => onExpandedChange(!expanded)}
        >
          <span className={styles.chevron} data-chevron data-folded={!expanded || undefined}><Icon name="chevron-down" size={12} /></span>
          <span className={styles.title}>{title}</span>
          {meta !== undefined && <span>{meta}</span>}
        </button>
      </div>
    )
  }
  return (
    <div className={cx(styles.sectionHeader, className)} {...props}>
      <span className={styles.title}>{title}</span>
      {meta !== undefined && <span>{meta}</span>}
      {action}
    </div>
  )
}
