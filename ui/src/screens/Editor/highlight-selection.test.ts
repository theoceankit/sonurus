import { describe, expect, test, vi } from 'vitest'
import type { Highlight, Segment } from '../../api/types'
import { createMarksStore, paragraphMarks, selectionWords } from './highlight-selection'

const segment = (start: number, text: string): Segment => ({ start, end: start + 1, text, speaker_raw: 'SPEAKER_00', speaker_resolved: null, unassigned: false, speaker_edited: false, text_edited: false })

// Two turns as the list draws them, the second paragraph with a mark and its icon.
function list() {
  const root = document.createElement('div')
  root.innerHTML = `
    <div data-speaker="a">
      <div data-segment-start="0"><p data-transcript-text="">We meet on Monday.</p></div>
      <div data-segment-start="2"><p data-transcript-text="">Bring <mark>the budget.<svg></svg></mark></p></div>
    </div>
    <div data-speaker="b">
      <div data-segment-start="4"><p data-transcript-text="">I will send it.</p></div>
    </div>`
  document.body.append(root)
  return root
}

const textOf = (root: Element, start: number) => root.querySelector(`[data-segment-start="${start}"] [data-transcript-text]`)!

describe('selectionWords', () => {
  test('widens a selection to whole words', () => {
    const root = list()
    const node = textOf(root, 0).firstChild!
    const range = document.createRange()
    range.setStart(node, 5) // "eet"
    range.setEnd(node, 12) // "Mo"
    expect(selectionWords(range, root)).toEqual({ from: { segment_start: 0, word: 1 }, to: { segment_start: 0, word: 3 } })
  })

  test('runs through paragraphs and turns, and into a mark', () => {
    const root = list()
    const range = document.createRange()
    range.setStart(textOf(root, 0).firstChild!, 11)
    range.setEnd(textOf(root, 4).firstChild!, 3)
    expect(selectionWords(range, root)).toEqual({ from: { segment_start: 0, word: 3 }, to: { segment_start: 4, word: 1 } })
    const inMark = document.createRange()
    inMark.setStart(textOf(root, 2).firstChild!, 0)
    inMark.setEnd(textOf(root, 2).querySelector('mark')!.firstChild!, 2)
    expect(selectionWords(inMark, root)).toEqual({ from: { segment_start: 2, word: 0 }, to: { segment_start: 2, word: 1 } })
  })

  test('white space alone between words touches none at its ends', () => {
    const root = list()
    const node = textOf(root, 0).firstChild!
    const range = document.createRange()
    range.setStart(node, 7) // after "meet"
    range.setEnd(node, 8) // before "on"
    expect(selectionWords(range, root)).toBeNull()
  })

  test('a selection that starts above the list starts at its first word', () => {
    const root = list()
    const range = document.createRange()
    range.setStart(root, 0)
    range.setEnd(textOf(root, 0).firstChild!, 2)
    expect(selectionWords(range, root)).toEqual({ from: { segment_start: 0, word: 0 }, to: { segment_start: 0, word: 0 } })
  })
})

describe('paragraphMarks', () => {
  test('lays each piece on the characters of its words, the icon on the last', () => {
    const segments = [segment(0, 'We meet on Monday.'), segment(2, 'Bring the budget.')]
    const highlights: Highlight[] = [{ id: 7, comment: 'Plan', pieces: [{ segment_start: 0, first_word: 2, last_word: 3 }, { segment_start: 2, first_word: 0, last_word: 0 }] }]
    expect(paragraphMarks(segments, highlights)).toEqual(new Map([
      [0, [{ id: 7, from: 8, to: 18, comment: true, last: false }]],
      [2, [{ id: 7, from: 0, to: 5, comment: true, last: true }]],
    ]))
  })

  test('a piece out of the text, as just after an edit, draws nothing', () => {
    const highlights: Highlight[] = [{ id: 1, comment: null, pieces: [{ segment_start: 0, first_word: 3, last_word: 9 }] }]
    expect(paragraphMarks([segment(0, 'Short text.')], highlights)).toEqual(new Map())
  })
})

describe('createMarksStore', () => {
  test('keeps the marks of a paragraph that did not change and tells only of changes', () => {
    const store = createMarksStore()
    const listener = vi.fn()
    store.subscribe(listener)
    const mark = { id: 1, from: 0, to: 2, comment: false, last: true }
    store.set(new Map([[0, [mark]], [2, [mark]]]))
    const first = store.get(0)
    store.set(new Map([[0, [{ ...mark }]], [2, [{ ...mark, comment: true }]]]))
    expect(store.get(0)).toBe(first)
    expect(store.get(2)[0].comment).toBe(true)
    expect(listener).toHaveBeenCalledTimes(2)
    store.set(new Map([[0, [{ ...mark }]], [2, [{ ...mark, comment: true }]]]))
    expect(listener).toHaveBeenCalledTimes(2)
    expect(store.get(9)).toEqual([])
  })
})
