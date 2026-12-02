import { useSyncExternalStore } from 'react'
import { wordSpans } from '../../api/highlight-words'
import type { Highlight, HighlightPoint, Segment } from '../../api/types'
import type { ParagraphMark } from '../../components/Paragraph/Paragraph'

// The characters of a paragraph's text before a point of a range: 0 for a point before
// the text, its length for one after it.
function offsetIn(text: Element, container: Node, offset: number): number {
  const whole = document.createRange()
  whole.selectNodeContents(text)
  const point = document.createRange()
  point.setStart(container, offset)
  if (whole.compareBoundaryPoints(Range.START_TO_START, point) >= 0) return 0
  if (whole.compareBoundaryPoints(Range.END_TO_END, point) <= 0) return text.textContent!.length
  const before = document.createRange()
  before.setStart(text, 0)
  before.setEnd(container, offset)
  return before.toString().length
}

// The words a selection in the transcript touches, whole: from the first word it
// touches to the last, through paragraphs and turns. Null when it touches none.
export function selectionWords(range: Range, list: Element): { from: HighlightPoint; to: HighlightPoint } | null {
  let from: HighlightPoint | null = null
  let to: HighlightPoint | null = null
  for (const paragraph of list.querySelectorAll<HTMLElement>('[data-segment-start]')) {
    if (!range.intersectsNode(paragraph)) continue
    const text = paragraph.querySelector('[data-transcript-text]')
    if (!text) continue
    const start = offsetIn(text, range.startContainer, range.startOffset)
    const end = offsetIn(text, range.endContainer, range.endOffset)
    const words = wordSpans(text.textContent!).flatMap(([a, b], word) => (a < end && b > start ? [word] : []))
    if (words.length === 0) continue
    const segmentStart = Number(paragraph.dataset.segmentStart)
    from ??= { segment_start: segmentStart, word: words[0] }
    to = { segment_start: segmentStart, word: words.at(-1)! }
  }
  return from && to ? { from, to } : null
}

// The marks of each paragraph, by the segment's start.
export function paragraphMarks(segments: readonly Segment[], highlights: readonly Highlight[]): Map<number, ParagraphMark[]> {
  const texts = new Map(segments.map(segment => [segment.start, segment.text]))
  const marks = new Map<number, ParagraphMark[]>()
  for (const highlight of highlights) {
    highlight.pieces.forEach((piece, i) => {
      const text = texts.get(piece.segment_start)
      const spans = text === undefined ? [] : wordSpans(text)
      const first = spans[piece.first_word]
      const last = spans[piece.last_word]
      if (!first || !last) return
      const mark = { id: highlight.id, from: first[0], to: last[1], comment: !!highlight.comment, last: i === highlight.pieces.length - 1 }
      marks.set(piece.segment_start, [...(marks.get(piece.segment_start) ?? []), mark])
    })
  }
  return marks
}

const NO_MARKS: readonly ParagraphMark[] = []

// The marks of all paragraphs, which each row reads for itself: a change renders the
// rows whose marks changed and not the list.
export interface MarksStore {
  get(start: number): readonly ParagraphMark[]
  set(marks: Map<number, ParagraphMark[]>): void
  subscribe(listener: () => void): () => void
}

const same = (a: readonly ParagraphMark[], b: readonly ParagraphMark[]) =>
  a.length === b.length && a.every((mark, i) => {
    const other = b[i]
    return mark.id === other.id && mark.from === other.from && mark.to === other.to && mark.comment === other.comment && mark.last === other.last
  })

export function createMarksStore(): MarksStore {
  let current = new Map<number, readonly ParagraphMark[]>()
  const listeners = new Set<() => void>()
  return {
    get: start => current.get(start) ?? NO_MARKS,
    set(marks) {
      const next = new Map<number, readonly ParagraphMark[]>()
      let changed = marks.size !== current.size
      for (const [start, list] of marks) {
        const before = current.get(start)
        if (before && same(before, list)) next.set(start, before)
        else {
          next.set(start, list)
          changed = true
        }
      }
      current = next
      if (changed) listeners.forEach(listener => listener())
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

export const useMarks = (store: MarksStore, start: number) => useSyncExternalStore(store.subscribe, () => store.get(start))
