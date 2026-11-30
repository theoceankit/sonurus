import { render } from '@testing-library/react'
import { expect, test } from 'vitest'
import { LEVEL_FLOOR_DB, LevelBars, levelFraction } from './LevelBars'

test('silence and nothing heard rest at 0, full scale reaches 1', () => {
  expect(levelFraction(null)).toBe(0)
  expect(levelFraction(undefined)).toBe(0)
  expect(levelFraction(-Infinity)).toBe(0)
  expect(levelFraction(LEVEL_FLOOR_DB - 20)).toBe(0)
  expect(levelFraction(-30)).toBeCloseTo(0.5)
  expect(levelFraction(0)).toBe(1)
  expect(levelFraction(6)).toBe(1)
})

test('three bars, the middle one rising most, hidden from assistive technology', () => {
  const { container } = render(<LevelBars level={0} />)
  const root = container.firstElementChild as HTMLElement
  expect(root.getAttribute('aria-hidden')).toBe('true')
  const levels = [...root.children].map(bar => Number((bar as HTMLElement).style.getPropertyValue('--level')))
  expect(levels).toHaveLength(3)
  expect(Math.max(...levels)).toBe(levels[1])
  expect(levels[1]).toBe(1)
})

test('in silence every bar is at rest', () => {
  const { container } = render(<LevelBars level={null} />)
  const levels = [...container.firstElementChild!.children].map(bar => Number((bar as HTMLElement).style.getPropertyValue('--level')))
  expect(levels).toEqual([0, 0, 0])
})
