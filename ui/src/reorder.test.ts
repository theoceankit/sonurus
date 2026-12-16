import { describe, expect, test } from 'vitest'
import { dropPlace, moveId, reorderIds, stepTarget } from './reorder'

describe('order', () => {
  test('reorderIds: before / after the target', () => {
    const ids = ['a', 'b', 'c', 'd']
    expect(reorderIds(ids, 'd', 'b', 'before')).toEqual(['a', 'd', 'b', 'c'])
    expect(reorderIds(ids, 'a', 'c', 'after')).toEqual(['b', 'c', 'a', 'd'])
    expect(reorderIds(ids, 'a', 'd', 'after')).toEqual(['b', 'c', 'd', 'a'])
    expect(reorderIds(ids, 'c', 'a', 'before')).toEqual(['c', 'a', 'b', 'd'])
  })

  test('reorderIds: onto itself or an unknown id, the same order', () => {
    const ids = ['a', 'b', 'c']
    expect(reorderIds(ids, 'b', 'b', 'after')).toEqual(ids)
    expect(reorderIds(ids, 'x', 'b', 'after')).toEqual(ids)
    expect(reorderIds(ids, 'a', 'x', 'after')).toEqual(ids)
  })

  test('reorderIds: does not change the input', () => {
    const ids = ['a', 'b']
    reorderIds(ids, 'a', 'b', 'after')
    expect(ids).toEqual(['a', 'b'])
  })

  test('dropPlace: upper half before, lower half after', () => {
    expect(dropPlace({ top: 100, height: 40 }, 110)).toBe('before')
    expect(dropPlace({ top: 100, height: 40 }, 119)).toBe('before')
    expect(dropPlace({ top: 100, height: 40 }, 120)).toBe('after')
    expect(dropPlace({ top: 100, height: 40 }, 139)).toBe('after')
  })

  test('moveId: a step up or down, not past the ends', () => {
    const ids = ['a', 'b', 'c']
    expect(moveId(ids, 'b', -1)).toEqual(['b', 'a', 'c'])
    expect(moveId(ids, 'b', 1)).toEqual(['a', 'c', 'b'])
    expect(moveId(ids, 'a', -1)).toBeNull()
    expect(moveId(ids, 'c', 1)).toBeNull()
    expect(moveId(ids, 'x', 1)).toBeNull()
    expect(ids).toEqual(['a', 'b', 'c'])
  })

  test('moveId among some items passes over the others', () => {
    const ids = ['a', 'x', 'b', 'y', 'c']
    const among = ['a', 'b', 'c']
    expect(moveId(ids, 'b', -1, among)).toEqual(['b', 'a', 'x', 'y', 'c'])
    expect(moveId(ids, 'b', 1, among)).toEqual(['a', 'x', 'y', 'c', 'b'])
    expect(moveId(ids, 'a', -1, among)).toBeNull()
    expect(moveId(ids, 'x', 1, among)).toBeNull()
  })

  test('stepTarget: the neighbour and the side, null at the ends', () => {
    expect(stepTarget([1, 2, 3], 2, -1)).toEqual({ target: 1, place: 'before' })
    expect(stepTarget([1, 2, 3], 2, 1)).toEqual({ target: 3, place: 'after' })
    expect(stepTarget([1, 2, 3], 1, -1)).toBeNull()
    expect(stepTarget([1, 2, 3], 4, 1)).toBeNull()
  })
})
