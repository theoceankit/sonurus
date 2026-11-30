import type { CSSProperties } from 'react'
import { cx } from '../../styles/cx'
import styles from './LevelBars.module.css'

// Below this a source is silent; 0 dBFS is the loudest.
export const LEVEL_FLOOR_DB = -60

// How far each bar rises at a given level, as in a call app: the middle one most, so
// the bars move as one shape rather than as a meter.
const SHAPE = [0.55, 1, 0.75] as const

// 0 for silence, 1 for full scale; nothing heard counts as silence.
export function levelFraction(db: number | null | undefined): number {
  if (db === null || db === undefined || !Number.isFinite(db)) return 0
  return Math.min(1, Math.max(0, (db - LEVEL_FLOOR_DB) / -LEVEL_FLOOR_DB))
}

interface LevelBarsProps {
  // The current level of a source in dBFS; null when it is not heard at all.
  level: number | null | undefined
  className?: string
}

// The sound of one source right now: three short bars that rise with it and rest as
// dots in silence. Decoration only: the button around them says what they are.
export function LevelBars({ level, className }: LevelBarsProps) {
  const fraction = levelFraction(level)
  return (
    <span className={cx(styles.levelBars, className)} aria-hidden="true">
      {SHAPE.map((weight, index) => (
        <span key={index} className={styles.bar} style={{ '--level': (fraction * weight).toFixed(3) } as CSSProperties} />
      ))}
    </span>
  )
}
