import { describe, expect, it } from 'vitest'
import { dateFilterLabel, pickDay, rangeError } from './DateFilterMenu'

describe('picking a range', () => {
  it('sets From and goes on to To', () => {
    expect(pickDay({ from: null, to: null, picking: 'from' }, '2026-11-02')).toEqual({ from: '2026-11-02', to: null, picking: 'to' })
  })

  it('keeps a To after the new From and drops one before it', () => {
    expect(pickDay({ from: null, to: '2026-11-20', picking: 'from' }, '2026-11-02')).toEqual({ from: '2026-11-02', to: '2026-11-20', picking: 'to' })
    expect(pickDay({ from: null, to: '2026-11-20', picking: 'from' }, '2026-11-25')).toEqual({ from: '2026-11-25', to: null, picking: 'to' })
  })

  it('ends the range on To and closes the calendar', () => {
    expect(pickDay({ from: '2026-11-02', to: null, picking: 'to' }, '2026-11-20')).toEqual({ from: '2026-11-02', to: '2026-11-20', picking: null })
    expect(pickDay({ from: '2026-11-02', to: null, picking: 'to' }, '2026-11-02')).toEqual({ from: '2026-11-02', to: '2026-11-02', picking: null })
  })

  it('starts again from a day before From', () => {
    expect(pickDay({ from: '2026-11-10', to: '2026-11-20', picking: 'to' }, '2026-11-03')).toEqual({ from: '2026-11-03', to: null, picking: 'to' })
  })

  it('takes To alone when From is open', () => {
    expect(pickDay({ from: null, to: null, picking: 'to' }, '2026-11-20')).toEqual({ from: null, to: '2026-11-20', picking: null })
  })
})

describe('date filter', () => {
  it('says what is chosen', () => {
    expect(dateFilterLabel({ preset: 'week' })).toBe('Last 7 days')
    expect(dateFilterLabel({ preset: 'custom', from: '2026-11-02', to: '2026-11-20' })).toBe('2 Nov 2026 – 20 Nov 2026')
    expect(dateFilterLabel({ preset: 'custom', from: '2026-11-02', to: '2026-11-02' })).toBe('2 Nov 2026')
    expect(dateFilterLabel({ preset: 'custom', from: '2026-11-02' })).toBe('From 2 Nov 2026')
    expect(dateFilterLabel({ preset: 'custom', to: '2026-11-20' })).toBe('Until 20 Nov 2026')
  })

  it('refuses From after To', () => {
    expect(rangeError('2026-11-20', '2026-11-02')).toBe('From must not be after To')
    expect(rangeError('2026-11-02', '2026-11-20')).toBeUndefined()
    expect(rangeError('2026-11-02', null)).toBeUndefined()
  })
})
