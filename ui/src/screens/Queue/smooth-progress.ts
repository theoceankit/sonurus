import { useEffect, useRef, useState } from 'react'
import type { JobProgressState } from '../../api/types'

// The share of the running job as the player fills it: it moves on between snapshots
// at the pace of the job, as far as a few seconds of it, and eases to each new share
// that comes, so the fill neither stops and jumps nor goes back.

// How far ahead of the last share the fill may go, in seconds of the job's pace: a
// snapshot comes at least that often while a step reports its share.
export const AHEAD_SECONDS = 6
// How quickly the fill closes on where it should be (seconds to cover about two thirds).
export const EASE_SECONDS = 0.35
// The fill is drawn this often at most: smooth to the eye, light while the models work.
const FRAME_MS = 1000 / 30

export interface Sample {
  fraction: number
  // The share of the job a second at its pace now; 0 while it cannot be told.
  pace: number
  // performance.now() of the snapshot, in ms.
  at: number
}

export function sampleOf(progress: JobProgressState, at: number): Sample {
  const { fraction, elapsed, remaining } = progress
  let pace = 0
  if (remaining !== null && remaining > 0) pace = (1 - fraction) / remaining
  else if (fraction > 0 && elapsed > 0) pace = fraction / elapsed
  return { fraction, pace, at }
}

// Where the fill should be at `now`: the last share, moved on at the pace, no further
// than AHEAD_SECONDS of it and never to the end.
export function targetAt(sample: Sample, now: number): number {
  const ahead = Math.min(Math.max(0, now - sample.at) / 1000, AHEAD_SECONDS) * sample.pace
  return Math.max(sample.fraction, Math.min(sample.fraction + ahead, 0.995))
}

// The fill one frame on: closer to the target, never back.
export function step(shown: number, target: number, frameMs: number): number {
  if (target <= shown) return shown
  const next = shown + (target - shown) * (1 - Math.exp(-frameMs / 1000 / EASE_SECONDS))
  return target - next < 0.0002 ? target : next
}

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

// The share to fill, from the running job's progress; null without one. With reduced
// motion it is the share as it comes.
export function useSmoothFraction(progress: JobProgressState | null | undefined): number | null {
  const fraction = progress?.fraction ?? null
  const elapsed = progress?.elapsed ?? null
  const remaining = progress?.remaining ?? null
  const running = fraction !== null
  const [shown, setShown] = useState<number | null>(fraction)
  const sample = useRef<Sample | null>(null)

  // A new sample when a snapshot brings new figures, not on every render.
  useEffect(() => {
    if (fraction === null || elapsed === null) {
      sample.current = null
      setShown(null)
      return
    }
    sample.current = sampleOf({ fraction, elapsed, remaining }, performance.now())
    if (reducedMotion()) setShown(current => Math.max(current ?? 0, fraction))
  }, [fraction, elapsed, remaining])

  useEffect(() => {
    if (!running || reducedMotion()) return
    let frame = 0
    let last = performance.now()
    const tick = (now: number) => {
      const current = sample.current
      if (current && now - last >= FRAME_MS) {
        const since = now - last
        setShown(value => step(value ?? current.fraction, targetAt(current, now), since))
        last = now
      }
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [running])

  return shown
}
