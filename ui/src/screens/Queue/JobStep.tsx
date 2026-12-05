import { Inline } from '../../components/Inline/Inline'
import { cx } from '../../styles/cx'
import shimmer from '../../styles/shimmer.module.css'
import styles from './JobStep.module.css'

interface JobStepProps {
  step: string
  // How long the job has run, as elapsedText() gives it.
  elapsed: string | null
  className?: string
}

// The running job's step, glinting as its row does, and how long it has run: in the
// compact header of a recording whose job runs.
export function JobStep({ step, elapsed, className }: JobStepProps) {
  return (
    <Inline gap={2} className={cx(styles.jobStep, className)}>
      <span className={cx(styles.step, shimmer.shimmer)}>{step}</span>
      {elapsed && <span className={styles.elapsed}>{elapsed}</span>}
    </Inline>
  )
}
