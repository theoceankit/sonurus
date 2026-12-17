import type { ComponentPropsWithRef, ReactNode } from 'react'
import { cx } from '../../styles/cx'
import { Icon } from '../Icon/Icon'
import type { IconName } from '../Icon/icon-names'
import { Tooltip } from '../Tooltip/Tooltip'
import styles from './FilterChip.module.css'

type FilterChipProps = Omit<ComponentPropsWithRef<'button'>, 'children' | 'value'> & {
  // What it filters by: shown while nothing is chosen.
  label: string
  icon: IconName
  // What is chosen; with it the chip is on and has a button that removes it.
  value?: string
  // Before the value in place of the icon, such as the speaker's avatar.
  lead?: ReactNode
  // Its menu is open: it looks pressed.
  open?: boolean
  onClear?: () => void
}

// A filter of a list: a button that opens its choices, and once something is
// chosen, the choice with a button that removes it. Props, ref included, go to the
// first button, so a menu can open from it through asChild.
export function FilterChip({ label, icon, value, lead, open, onClear, type = 'button', className, ...props }: FilterChipProps) {
  const on = value !== undefined
  return (
    <span className={cx(styles.filterChip, on && styles.on, open && styles.open, className)}>
      {/* A choice cut to fit shows whole in a tooltip. */}
      <Tooltip text={on ? value : label} whenCut>
        <button type={type} className={styles.main} aria-label={on ? `${label}: ${value}` : undefined} {...props}>
          {on && lead ? lead : <Icon name={icon} size={12} className={styles.icon} />}
          <span className={styles.text}>{on ? value : label}</span>
          {!on && <Icon name="chevron-down" size={12} className={styles.icon} />}
        </button>
      </Tooltip>
      {on && (
        <button type="button" className={styles.clear} aria-label={`Remove ${label.toLowerCase()} filter`} onClick={onClear}>
          <Icon name="close" size={12} />
        </button>
      )}
    </span>
  )
}
