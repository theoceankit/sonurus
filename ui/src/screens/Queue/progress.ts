import { useEffect, useState } from 'react'
import type { JobProgressState } from '../../api/types'

// The step during which Whisper makes text: more of it may come while it runs.
export const TRANSCRIBING_STEP = 'Transcribing audio…'

// About how long the running job has left, at the end of its row in the queue; null
// while it is estimated.
export function remainingShort(seconds: number | null | undefined): string | null {
  if (seconds === null || seconds === undefined) return null
  if (seconds < 60) return '<1 min'
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest ? `${hours} h ${rest} min` : `${hours} h`
}

// The same, as a screen reader says it after the job's state.
export function remainingSpoken(seconds: number | null | undefined): string | null {
  if (seconds === null || seconds === undefined) return null
  return seconds < 60 ? 'less than a minute left' : `about ${remainingShort(seconds)} left`
}

// How long the running job has run, after its step, as a person would say it: 4s,
// 1m 12s, 1h 4m.
export function elapsedText(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds))
  if (whole < 60) return `${whole}s`
  if (whole < 3600) return `${Math.floor(whole / 60)}m ${whole % 60}s`
  return `${Math.floor(whole / 3600)}h ${Math.floor((whole % 3600) / 60)}m`
}

// How long the running job has run, in seconds, counting on between snapshots: a step
// that reports no share, such as loading the models, sends none for a while.
export function useElapsed(progress: JobProgressState | null | undefined): number | null {
  const elapsed = progress?.elapsed ?? null
  const [now, setNow] = useState(() => ({ elapsed, since: Date.now(), at: Date.now() }))
  if (now.elapsed !== elapsed) setNow({ elapsed, since: Date.now(), at: Date.now() })
  useEffect(() => {
    if (elapsed === null) return
    const id = setInterval(() => setNow(current => ({ ...current, at: Date.now() })), 1000)
    return () => clearInterval(id)
  }, [elapsed])
  if (elapsed === null) return null
  return elapsed + Math.max(0, (now.at - now.since) / 1000)
}
