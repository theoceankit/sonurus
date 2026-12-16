// Rows selected in the sidebar, as in a file manager: recordings by their ids, or rows of
// others, such as jobs of the queue, by their keys. order is every row of one kind in the
// list from the top, across its sections; a selection keeps that order.

export type SelectKeys = { toggle: boolean; range: boolean }

// What a click does to the selection: null when it is a plain click, which opens the
// row and leaves only it selected. The anchor is where a range starts.
export function clickSelection<T>(order: readonly T[], selected: readonly T[], anchor: T | null, id: T, keys: SelectKeys): T[] | null {
  if (keys.range && anchor !== null && order.includes(anchor)) {
    const range = rangeOf(order, anchor, id)
    return keys.toggle ? inOrder(order, [...selected, ...range]) : range
  }
  if (keys.toggle) return selected.includes(id) ? selected.filter(other => other !== id) : inOrder(order, [...selected, id])
  return null
}

// From the anchor to id, both included, whichever comes first.
export function rangeOf<T>(order: readonly T[], anchor: T, id: T): T[] {
  const from = order.indexOf(anchor)
  const to = order.indexOf(id)
  if (from < 0 || to < 0) return [id]
  return order.slice(Math.min(from, to), Math.max(from, to) + 1)
}

// The row an arrow key, Home or End goes to from id; null at the end of the list.
export function stepFrom<T>(order: readonly T[], id: T, key: string): T | null {
  if (order.length === 0) return null
  if (key === 'Home') return order[0]
  if (key === 'End') return order[order.length - 1]
  const at = order.indexOf(id)
  const next = at + (key === 'ArrowDown' ? 1 : key === 'ArrowUp' ? -1 : 0)
  return next === at || next < 0 || next >= order.length ? null : order[next]
}

// The selection without what left the list.
export function stillListed<T>(order: readonly T[], selected: readonly T[]): T[] {
  return selected.filter(id => order.includes(id))
}

const inOrder = <T>(order: readonly T[], ids: T[]) => order.filter(id => ids.includes(id))
