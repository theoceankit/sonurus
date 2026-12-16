// The order of a list the user rearranges, by dragging a row onto another or by a step
// with Alt+Up and Alt+Down: the transcription queue and Pinned.

export type DropPlace = 'before' | 'after'

// The order after dropping one item before or after another. Onto itself or an
// unknown id it stays as it was. The input is not changed.
export function reorderIds<T>(ids: readonly T[], draggedId: T, targetId: T, place: DropPlace): T[] {
  if (draggedId === targetId || !ids.includes(draggedId) || !ids.includes(targetId)) return [...ids]
  const rest = ids.filter(id => id !== draggedId)
  const at = rest.indexOf(targetId) + (place === 'after' ? 1 : 0)
  return [...rest.slice(0, at), draggedId, ...rest.slice(at)]
}

// Where a dragged row lands next to the row under the pointer.
export function dropPlace(rect: { top: number; height: number }, clientY: number): DropPlace {
  return clientY < rect.top + rect.height / 2 ? 'before' : 'after'
}

// The neighbour an item passes a step up or down, among the items given, and on which
// side it lands; null when it cannot move that way.
export function stepTarget<T>(among: readonly T[], id: T, step: -1 | 1): { target: T; place: DropPlace } | null {
  const target = among[among.indexOf(id) + step]
  if (!among.includes(id) || target === undefined) return null
  return { target, place: step < 0 ? 'before' : 'after' }
}

// The order with one item a step up or down: past its neighbour among the items given,
// by default all of them, the others staying where they are. null when it cannot move
// that way.
export function moveId<T>(ids: readonly T[], id: T, step: -1 | 1, among: readonly T[] = ids): T[] | null {
  const to = stepTarget(among, id, step)
  return to && reorderIds(ids, id, to.target, to.place)
}
