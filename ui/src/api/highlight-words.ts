import type { Highlight, HighlightPoint, Segment } from './types'

// The words of a text as the backend counts them (app/services/highlight_ranges.py):
// runs of characters other than white space, the white space of Python and of
// JavaScript together. tests/fixtures/highlights/words.json keeps the two alike.
const WORD = /[^\t\n\v\f\r\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+/g

// [start, end) of each word, in characters of the string.
export function wordSpans(text: string): [number, number][] {
  return [...text.matchAll(WORD)].map(match => [match.index, match.index + match[0].length])
}

// A word of the transcript as a number through all of it in reading order, and back.
export interface WordIndex {
  at(point: HighlightPoint): number | null
  point(index: number): HighlightPoint
  count: number
}

export function wordIndex(segments: readonly Pick<Segment, 'start' | 'text'>[]): WordIndex {
  const ordered = [...segments].sort((a, b) => a.start - b.start)
  const firsts: number[] = []
  const counts: number[] = []
  let count = 0
  for (const segment of ordered) {
    firsts.push(count)
    counts.push(wordSpans(segment.text).length)
    count += counts.at(-1)!
  }
  return {
    count,
    at: ({ segment_start, word }) => {
      const i = ordered.findIndex(segment => segment.start === segment_start)
      return i < 0 || word < 0 || word >= counts[i] ? null : firsts[i] + word
    },
    point: index => {
      let i = ordered.length - 1
      while (i > 0 && firsts[i] > index) i--
      return { segment_start: ordered[i].start, word: index - firsts[i] }
    },
  }
}

// A highlight as the run of its words in the whole transcript.
export interface Span { id: number | null; first: number; last: number; comment: string | null }

export function spanOf(highlight: Highlight, index: WordIndex): Span | null {
  const first = highlight.pieces[0]
  const last = highlight.pieces.at(-1)
  if (!first || !last) return null
  const a = index.at({ segment_start: first.segment_start, word: first.first_word })
  const b = index.at({ segment_start: last.segment_start, word: last.last_word })
  return a === null || b === null ? null : { id: highlight.id, first: a, last: b, comment: highlight.comment }
}

export function piecesOf(span: Pick<Span, 'first' | 'last'>, segments: readonly Pick<Segment, 'start' | 'text'>[]): Highlight['pieces'] {
  const pieces: Highlight['pieces'] = []
  let first = 0
  for (const segment of [...segments].sort((a, b) => a.start - b.start)) {
    const count = wordSpans(segment.text).length
    const a = Math.max(span.first, first)
    const b = Math.min(span.last, first + count - 1)
    if (a <= b) pieces.push({ segment_start: segment.start, first_word: a - first, last_word: b - first })
    first += count
  }
  return pieces
}

// Whether a run of words has a highlighted one.
export function touchesHighlight(first: number, last: number, highlights: readonly Highlight[], index: WordIndex): boolean {
  return highlights.some(highlight => {
    const span = spanOf(highlight, index)
    return span !== null && span.first <= last && span.last >= first
  })
}

// The rules of the backend, for the fixtures that stand in for it.
const joined = (comments: (string | null)[]) => comments.filter(Boolean).join('\n\n') || null

export function normalize(spans: readonly Span[]): Span[] {
  const result: Span[] = []
  for (const span of [...spans].sort((a, b) => a.first - b.first || a.last - b.last)) {
    const last = result.at(-1)
    if (last && span.first <= last.last + 1) {
      result[result.length - 1] = { ...last, last: Math.max(last.last, span.last), comment: joined([last.comment, span.comment]) }
    } else {
      result.push({ ...span })
    }
  }
  return result
}

export function addSpan(spans: readonly Span[], first: number, last: number): { spans: Span[]; kept: number | null } {
  const all = normalize(spans)
  const touched = all.filter(span => span.last >= first - 1 && span.first <= last + 1)
  const rest = all.filter(span => !touched.includes(span))
  const head = touched[0]
  if (!head) return { spans: normalize([...rest, { id: null, first, last, comment: null }]), kept: null }
  const merged = {
    id: head.id,
    first: Math.min(first, head.first),
    last: Math.max(last, touched.at(-1)!.last),
    comment: joined(touched.map(span => span.comment)),
  }
  return { spans: normalize([...rest, merged]), kept: head.id }
}

export function removeSpan(spans: readonly Span[], first: number, last: number): Span[] {
  return normalize(spans).flatMap(span => {
    if (span.last < first || span.first > last) return [span]
    const parts = [[span.first, first - 1], [last + 1, span.last]].filter(([a, b]) => a <= b)
    return parts.map(([a, b], i) => (i === 0 ? { ...span, first: a, last: b } : { id: null, first: a, last: b, comment: null }))
  })
}
