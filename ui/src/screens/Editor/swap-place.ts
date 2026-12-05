// The place of the transcript as the transcript and the note swap: the first paragraph
// in view, and how far into it the top of the list is, as a share of its height, since
// it wraps to another height in its new place. The transcript there is a new list,
// scrolled back to it.
export type TranscriptPlace = { start: string; share: number }

const scrollerIn = (root: Element) => root.querySelector<HTMLElement>('[data-transcript-scroll]')

export function transcriptPlace(root: Element): TranscriptPlace | null {
  const scroller = scrollerIn(root)
  if (!scroller || scroller.scrollTop === 0) return null
  const top = scroller.getBoundingClientRect().top
  for (const paragraph of scroller.querySelectorAll<HTMLElement>('[data-segment-start]')) {
    const box = paragraph.getBoundingClientRect()
    if (box.bottom <= top) continue
    const share = box.height > 0 ? Math.max(0, top - box.top) / box.height : 0
    return { start: paragraph.dataset.segmentStart!, share }
  }
  return null
}

// A turn off screen counts with an estimated height until it is drawn, so a caller
// takes the place again once the turns around it have been drawn.
export function restoreTranscriptPlace(root: Element, place: TranscriptPlace | null) {
  const scroller = scrollerIn(root)
  if (!scroller || !place) return
  const paragraph = scroller.querySelector<HTMLElement>(`[data-segment-start="${CSS.escape(place.start)}"]`)
  if (!paragraph) return
  const box = paragraph.getBoundingClientRect()
  scroller.scrollTop += box.top - scroller.getBoundingClientRect().top + place.share * box.height
}
