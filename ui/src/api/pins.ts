import type { TranscriptListItem } from './types'

// The pins of the recordings list as the backend keeps them: pinned is a recording's
// place in Pinned, the smallest on top, and null (or left out) when it is not pinned.

const isPinned = (item: TranscriptListItem) => item.pinned != null

// The pinned recordings, top first.
export function pinnedIdsOf(items: readonly TranscriptListItem[]): number[] {
  return items.filter(isPinned).sort((a, b) => a.pinned! - b.pinned!).map(item => item.id)
}

// The list after Pin or Unpin of ids, as the backend answers it: newly pinned ones on
// top in the order given, one pinned already in its place.
export function withPins(items: readonly TranscriptListItem[], ids: readonly number[], pinned: boolean): TranscriptListItem[] {
  if (!pinned) return items.map(item => (ids.includes(item.id) ? { ...item, pinned: null } : item))
  const fresh = [...new Set(ids)].filter(id => items.some(item => item.id === id && !isPinned(item)))
  const places = items.filter(isPinned).map(item => item.pinned!)
  const first = (places.length ? Math.min(...places) : 0) - fresh.length
  return items.map(item => (fresh.includes(item.id) ? { ...item, pinned: first + fresh.indexOf(item.id) } : item))
}

// The list with Pinned in the order given, top first.
export function withPinOrder(items: readonly TranscriptListItem[], ids: readonly number[]): TranscriptListItem[] {
  return items.map(item => (ids.includes(item.id) ? { ...item, pinned: ids.indexOf(item.id) } : item))
}
