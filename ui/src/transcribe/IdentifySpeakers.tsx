import { FieldRow } from '../components/FieldRow/FieldRow'
import { Toggle } from '../components/Toggle/Toggle'
import styles from './IdentifySpeakers.module.css'

export interface IdentifySpeakersProps {
  checked: boolean
  // The diarization model is there. It comes with the app: only a broken installation
  // lacks it, and then the switch can only go off.
  available: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
}

export const DIARIZATION_MISSING = 'The diarization model is missing. Reinstall Sonorus.'

// Whether a run looks for speakers. Without the model the run still goes, as text alone.
export function IdentifySpeakers({ checked, available, disabled = false, onChange }: IdentifySpeakersProps) {
  return (
    <FieldRow
      className={styles.row}
      label="Identify speakers"
      hint={available ? undefined : DIARIZATION_MISSING}
    >
      <Toggle label="Identify speakers" checked={checked} disabled={disabled || (!available && !checked)} onChange={onChange} />
    </FieldRow>
  )
}
