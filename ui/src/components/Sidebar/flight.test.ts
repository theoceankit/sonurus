import { describe, expect, test } from 'vitest'
import { flights, movedKeys, type Layout } from './flight'

const at = (top: number, left = 0) => ({ top, left })

describe('movedKeys', () => {
  test('a row that went to another section is moved, those that only shift are not', () => {
    const before: Layout = [{ title: 'This week', keys: ['rec:1', 'rec:2', 'rec:3'] }]
    const after: Layout = [{ title: 'Pinned', keys: ['rec:2'] }, { title: 'This week', keys: ['rec:1', 'rec:3'] }]
    expect([...movedKeys(before, after)]).toEqual(['rec:2'])
  })

  test('within a section, the rows whose order among the others changed are moved', () => {
    const before: Layout = [{ title: 'Pinned', keys: ['rec:1', 'rec:2', 'rec:3', 'rec:4'] }]
    const after: Layout = [{ title: 'Pinned', keys: ['rec:1', 'rec:3', 'rec:2', 'rec:4'] }]
    expect([...movedKeys(before, after)].sort()).toEqual(['rec:2', 'rec:3'])
  })

  test('a row that came or went is not moved, nor are the rows it shifts', () => {
    const before: Layout = [{ title: 'This week', keys: ['rec:1', 'rec:2'] }]
    const after: Layout = [{ title: 'This week', keys: ['rec:9', 'rec:1'] }]
    expect([...movedKeys(before, after)]).toEqual([])
  })
})

describe('flights', () => {
  test('what changed place flies from where it was; what stayed does nothing', () => {
    const before = new Map([['rec:1', at(0)], ['rec:2', at(30)], ['rec:3', at(60)]])
    const after = new Map([['rec:1', at(30)], ['rec:2', at(0)], ['rec:3', at(60)]])
    expect(flights(before, after, new Set(['rec:2']), false)).toEqual([
      { key: 'rec:1', kind: 'fly', dx: 0, dy: -30, raised: false },
      { key: 'rec:2', kind: 'fly', dx: 0, dy: 30, raised: true },
    ])
  })

  test('what was not there before fades in', () => {
    const before = new Map([['rec:1', at(0)]])
    const after = new Map([['head:Pinned', at(0)], ['rec:1', at(30)]])
    expect(flights(before, after, new Set(), false)).toEqual([
      { key: 'head:Pinned', kind: 'arrive' },
      { key: 'rec:1', kind: 'fly', dx: 0, dy: -30, raised: false },
    ])
  })

  test('less than half a pixel is no move', () => {
    const before = new Map([['rec:1', at(10.2)]])
    const after = new Map([['rec:1', at(10)]])
    expect(flights(before, after, new Set(), false)).toEqual([])
  })

  test('with reduced motion nothing travels: a moved row fades in at its place, the others jump', () => {
    const before = new Map([['rec:1', at(0)], ['rec:2', at(30)]])
    const after = new Map([['rec:1', at(30)], ['rec:2', at(0)], ['head:Pinned', at(60)]])
    expect(flights(before, after, new Set(['rec:2']), true)).toEqual([
      { key: 'rec:2', kind: 'arrive' },
      { key: 'head:Pinned', kind: 'arrive' },
    ])
  })
})
