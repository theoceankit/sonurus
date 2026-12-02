import { useId, type ComponentPropsWithRef } from 'react'
import { cx } from '../../styles/cx'
import field from '../../styles/field.module.css'
import { formatDay, type Day } from '../Calendar/calendar-days'
import { Icon } from '../Icon/Icon'
import { IconButton } from '../IconButton/IconButton'
import { Stack } from '../Stack/Stack'
import styles from './DateField.module.css'

type DateFieldProps = Omit<ComponentPropsWithRef<'button'>, 'value' | 'children'> & {
  label: string
  value: Day | null
  // Shown while no day is chosen.
  placeholder?: string
  // Its calendar is open: the field rings as one being typed in.
  open?: boolean
  onClear?: () => void
}

// A day, written as the app writes dates, in a box like TextField. The box is a
// button that opens a calendar; the screen decides where the calendar shows.
export function DateField({ label, value, placeholder = 'Any date', open, onClear, className, type = 'button', ...props }: DateFieldProps) {
  const labelId = useId()
  return (
    <Stack gap={1} align="stretch" className={cx(styles.dateField, className)}>
      <span id={labelId} className={styles.label}>{label}</span>
      <div className={cx(field.field, styles.box, open && styles.open)}>
        <button
          type={type}
          className={styles.button}
          aria-labelledby={labelId}
          aria-expanded={open ?? false}
          aria-haspopup="dialog"
          aria-description={value ? formatDay(value) : placeholder}
          {...props}
        >
          <Icon name="calendar" size={12} className={styles.icon} />
          <span className={cx(styles.text, !value && styles.placeholder)}>{value ? formatDay(value) : placeholder}</span>
        </button>
        {value && onClear && <IconButton icon="close" size="xs" label={`Clear ${label.toLowerCase()}`} onClick={onClear} />}
      </div>
    </Stack>
  )
}
