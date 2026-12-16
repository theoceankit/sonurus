import { expect, test } from 'vitest'
import { pinnedIdsOf, withPinOrder, withPins } from './pins'
import type { TranscriptListItem } from './types'

const item = (id: number, pinned: number | null = null) => ({ id, pinned }) as TranscriptListItem
const LIST = [item(1), item(2, 5), item(3), item(4, -2), item(5)]

test('pinnedIdsOf: the pinned ones, the smallest place on top', () => {
  expect(pinnedIdsOf(LIST)).toEqual([4, 2])
  expect(pinnedIdsOf([item(1), { id: 2 } as TranscriptListItem])).toEqual([])
})

test('withPins: new ones on top in the order given, a pinned one keeps its place', () => {
  expect(pinnedIdsOf(withPins(LIST, [5, 2, 1], true))).toEqual([5, 1, 4, 2])
  expect(pinnedIdsOf(withPins([item(1), item(2)], [2, 1], true))).toEqual([2, 1])
  expect(pinnedIdsOf(withPins(LIST, [9], true))).toEqual([4, 2])
})

test('withPins: unpinned ones leave, the rest keep their order', () => {
  expect(pinnedIdsOf(withPins(LIST, [4, 3], false))).toEqual([2])
})

test('withPinOrder: the order given', () => {
  expect(pinnedIdsOf(withPinOrder(LIST, [2, 4]))).toEqual([2, 4])
})

test('the list is not changed', () => {
  withPins(LIST, [1], true)
  withPinOrder(LIST, [2, 4])
  expect(LIST.map(row => row.pinned)).toEqual([null, 5, null, -2, null])
})
