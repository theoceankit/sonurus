// The progress of the running job: how much of the whole job is done, from 0 to 1,
// how long it has run and about how long is left (null while it is estimated).
export interface JobProgressState {
  fraction: number
  elapsed: number
  remaining: number | null
}

// About how long the running job has left, at the end of its row in the queue; null
// while it is estimated.
export function remainingShort(seconds: number | null): string | null {
  if (seconds === null) return null
  if (seconds < 60) return '<1 min'
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest ? `${hours} h ${rest} min` : `${hours} h`
}
