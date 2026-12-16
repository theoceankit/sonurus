import { describe, expect, test } from 'vitest'
import { clickSelection, rangeOf, stepFrom, stillListed } from './multi-select'

const ORDER = [5, 3, 8, 1, 9]
const plain = { toggle: false, range: false }
const toggle = { toggle: true, range: false }
const range = { toggle: false, range: true }
const both = { toggle: true, range: true }

describe('a click', () => {
  test('a plain one leaves the selection to the recording it opens', () => {
    expect(clickSelection(ORDER, [3, 8], 3, 1, plain)).toBeNull()
  })

  test('with Ctrl or Cmd adds the row, or takes it away, in the order of the list', () => {
    expect(clickSelection(ORDER, [8], 8, 5, toggle)).toEqual([5, 8])
    expect(clickSelection(ORDER, [5, 8], 8, 5, toggle)).toEqual([8])
    expect(clickSelection(ORDER, [8], 8, 8, toggle)).toEqual([])
  })

  test('with Shift selects from the anchor to the row, either way', () => {
    expect(clickSelection(ORDER, [5], 3, 1, range)).toEqual([3, 8, 1])
    expect(clickSelection(ORDER, [5], 1, 3, range)).toEqual([3, 8, 1])
  })

  test('with Ctrl and Shift adds the range to what is selected', () => {
    expect(clickSelection(ORDER, [5], 1, 9, both)).toEqual([5, 1, 9])
  })

  test('with Shift and no anchor in the list acts as a plain or a Ctrl click', () => {
    expect(clickSelection(ORDER, [5], null, 1, range)).toBeNull()
    expect(clickSelection(ORDER, [5], 42, 1, both)).toEqual([5, 1])
  })
})

test('a range of one row is that row', () => {
  expect(rangeOf(ORDER, 8, 8)).toEqual([8])
})

describe('the keys that move', () => {
  test('go up and down, and stop at the ends', () => {
    expect(stepFrom(ORDER, 8, 'ArrowDown')).toBe(1)
    expect(stepFrom(ORDER, 8, 'ArrowUp')).toBe(3)
    expect(stepFrom(ORDER, 9, 'ArrowDown')).toBeNull()
    expect(stepFrom(ORDER, 5, 'ArrowUp')).toBeNull()
  })

  test('Home and End go to the first and the last row', () => {
    expect(stepFrom(ORDER, 8, 'Home')).toBe(5)
    expect(stepFrom(ORDER, 8, 'End')).toBe(9)
    expect(stepFrom([], 8, 'End')).toBeNull()
  })
})

test('what left the list leaves the selection', () => {
  expect(stillListed(ORDER, [42, 8, 5])).toEqual([8, 5])
})

test('rows of others are selected by their keys the same way', () => {
  const jobs = ['a', 'b', 'c']
  expect(clickSelection(jobs, ['a'], 'a', 'c', { toggle: false, range: true })).toEqual(['a', 'b', 'c'])
  expect(clickSelection(jobs, ['c'], 'c', 'a', { toggle: true, range: false })).toEqual(['a', 'c'])
  expect(stillListed(jobs, ['c', 'gone'])).toEqual(['c'])
})
