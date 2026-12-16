// Rows of the sidebar that change place fly there from where they were, instead of
// jumping: a recording pinned or unpinned, or moved within Pinned. The way is played
// by CSS (Sidebar.module.css, on the motion tokens); this works out who moves and how
// far, first and last as in FLIP.

// The rows of every section by their keys, in order.
export type Layout = { title: string; keys: string[] }[]

export interface Place {
  top: number
  left: number
}

export type Flight =
  // From dx, dy off its place back to it; raised over the rows it passes.
  | { key: string; kind: 'fly'; dx: number; dy: number; raised: boolean }
  // Fades in where it is.
  | { key: string; kind: 'arrive' }

// The rows that changed place of their own, rather than being shifted by others: those
// that went to another section, and those whose order among the rows of their section
// that stayed in it changed.
export function movedKeys(before: Layout, after: Layout): Set<string> {
  const sectionOf = (layout: Layout) => new Map(layout.flatMap(section => section.keys.map(key => [key, section.title] as const)))
  const was = sectionOf(before)
  const is = sectionOf(after)
  const moved = new Set<string>()
  for (const section of after) {
    const old = before.find(other => other.title === section.title)?.keys ?? []
    const stayed = (keys: string[]) => keys.filter(key => was.get(key) === section.title && is.get(key) === section.title)
    const then = stayed(old)
    const now = stayed(section.keys)
    now.forEach((key, index) => { if (then[index] !== key) moved.add(key) })
    for (const key of section.keys) if (was.has(key) && was.get(key) !== section.title) moved.add(key)
  }
  return moved
}

// What each row does, in the order of `after`. With reduced motion nothing travels:
// a row that moved of its own fades in at its new place, and the rows it shifts jump.
export function flights(before: Map<string, Place>, after: Map<string, Place>, moved: Set<string>, reduced: boolean): Flight[] {
  const result: Flight[] = []
  for (const [key, place] of after) {
    const from = before.get(key)
    if (!from) {
      result.push({ key, kind: 'arrive' })
      continue
    }
    const dx = from.left - place.left
    const dy = from.top - place.top
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue
    if (reduced) {
      if (moved.has(key)) result.push({ key, kind: 'arrive' })
      continue
    }
    result.push({ key, kind: 'fly', dx, dy, raised: moved.has(key) })
  }
  return result
}

// Where each row and header is now, as it is seen: a row on its way is where its
// way has brought it.
export function placesIn(root: Element | null): Map<string, Place> {
  const places = new Map<string, Place>()
  if (!root) return places
  for (const element of root.querySelectorAll<HTMLElement>('[data-flight]')) {
    const { top, left } = element.getBoundingClientRect()
    places.set(element.dataset.flight!, { top, left })
  }
  return places
}

// Takes a row off its way at once, where it should end.
export function land(element: HTMLElement) {
  delete element.dataset.flying
  delete element.dataset.raised
  element.style.transform = ''
}

// Puts each row on its way. A row on a way already is landed first, so that its place
// is measured where it ends, and leaves from where `before` saw it.
export function fly(root: Element, plan: Flight[]) {
  const elements = new Map(Array.from(root.querySelectorAll<HTMLElement>('[data-flight]')).map(element => [element.dataset.flight!, element]))
  for (const flight of plan) {
    const element = elements.get(flight.key)
    if (!element) continue
    land(element)
    if (flight.kind === 'arrive') {
      // Off for a frame, so the animation starts over on a row that arrives again.
      void element.offsetWidth
      element.dataset.flying = 'arrive'
      continue
    }
    element.style.transform = `translate(${flight.dx}px, ${flight.dy}px)`
    if (flight.raised) element.dataset.raised = ''
    // The offset is taken at once; the way back to the place is the transition.
    void element.offsetWidth
    element.dataset.flying = 'fly'
    element.style.transform = ''
  }
}
