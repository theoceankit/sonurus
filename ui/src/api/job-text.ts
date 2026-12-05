import type { TextFragment, TextFragmentsEvent } from './types'

// The text a job has so far, after one more text_fragments event of WS /ws/queue.
// With reset the event is the whole text. Otherwise its fragments start at index `at`:
// those this window already has came with the whole text it got on connecting and are
// skipped; the rest are added.
export function withTextEvent(current: readonly TextFragment[] | undefined, event: TextFragmentsEvent): TextFragment[] {
  if (event.reset) return [...event.fragments]
  const have = current ?? []
  const skip = Math.max(0, have.length - event.at)
  if (skip >= event.fragments.length) return [...have]
  return [...have, ...event.fragments.slice(skip)]
}
