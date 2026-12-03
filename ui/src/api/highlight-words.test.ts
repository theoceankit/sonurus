import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, test } from 'vitest'
import { addSpan, piecesOf, removeSpan, spanOf, touchesHighlight, wordIndex, wordSpans } from './highlight-words'

// Shared with the backend (tests/test_highlight_ranges.py): both count the same words.
const WORDS: { text: string; words: string[] }[] = JSON.parse(
  readFileSync(resolve(process.cwd(), '../tests/fixtures/highlights/words.json'), 'utf-8'),
)

const segments = [
  { start: 2, text: 'Bring the budget.' },
  { start: 0, text: 'We meet on Monday.' },
]

describe('words', () => {
  test.each(WORDS)('split as the backend splits $text', ({ text, words }) => {
    expect(wordSpans(text).map(([a, b]) => text.slice(a, b))).toEqual(words)
  })

  test('are numbered through the transcript in reading order', () => {
    const index = wordIndex(segments)
    expect(index.count).toBe(7)
    expect(index.at({ segment_start: 2, word: 0 })).toBe(4)
    expect(index.at({ segment_start: 2, word: 3 })).toBeNull()
    expect(index.at({ segment_start: 5, word: 0 })).toBeNull()
    expect(index.point(5)).toEqual({ segment_start: 2, word: 1 })
    expect(index.point(0)).toEqual({ segment_start: 0, word: 0 })
  })
})

describe('highlights', () => {
  const highlight = { id: 3, comment: 'Plan', pieces: [{ segment_start: 0, first_word: 2, last_word: 3 }, { segment_start: 2, first_word: 0, last_word: 0 }] }

  test('a highlight is a run of words and back', () => {
    const index = wordIndex(segments)
    const span = spanOf(highlight, index)!
    expect(span).toEqual({ id: 3, first: 2, last: 4, comment: 'Plan' })
    expect(piecesOf(span, segments)).toEqual(highlight.pieces)
  })

  test('a run touches a highlight when they share a word', () => {
    const index = wordIndex(segments)
    expect(touchesHighlight(0, 1, [highlight], index)).toBe(false)
    expect(touchesHighlight(4, 6, [highlight], index)).toBe(true)
  })

  test('adding merges what it touches, the first keeping its id', () => {
    const { spans, kept } = addSpan([{ id: 1, first: 0, last: 1, comment: 'A' }, { id: 2, first: 5, last: 5, comment: 'B' }], 2, 4)
    expect(kept).toBe(1)
    expect(spans).toEqual([{ id: 1, first: 0, last: 5, comment: 'A\n\nB' }])
    expect(addSpan([{ id: 1, first: 0, last: 1, comment: null }], 3, 3)).toEqual({
      spans: [{ id: 1, first: 0, last: 1, comment: null }, { id: null, first: 3, last: 3, comment: null }], kept: null,
    })
  })

  test('removing cuts and the first part keeps the comment', () => {
    expect(removeSpan([{ id: 1, first: 0, last: 9, comment: 'A' }], 3, 4)).toEqual([
      { id: 1, first: 0, last: 2, comment: 'A' }, { id: null, first: 5, last: 9, comment: null },
    ])
    expect(removeSpan([{ id: 1, first: 2, last: 3, comment: 'A' }], 0, 5)).toEqual([])
  })
})
