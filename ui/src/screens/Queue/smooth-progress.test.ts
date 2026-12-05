import { expect, test } from 'vitest'
import { AHEAD_SECONDS, sampleOf, step, targetAt } from './smooth-progress'

test('the pace is the rest of the job over the time left, or the share so far over the time run', () => {
  expect(sampleOf({ fraction: 0.4, elapsed: 40, remaining: 60 }, 0).pace).toBeCloseTo(0.01)
  expect(sampleOf({ fraction: 0.2, elapsed: 20, remaining: null }, 0).pace).toBeCloseTo(0.01)
  expect(sampleOf({ fraction: 0, elapsed: 5, remaining: null }, 0).pace).toBe(0)
})

test('between snapshots the fill moves on at the pace, a few seconds of it at most', () => {
  const sample = sampleOf({ fraction: 0.4, elapsed: 40, remaining: 60 }, 1000)
  expect(targetAt(sample, 1000)).toBeCloseTo(0.4)
  expect(targetAt(sample, 3000)).toBeCloseTo(0.42)
  expect(targetAt(sample, 1000 + 60_000)).toBeCloseTo(0.4 + AHEAD_SECONDS * 0.01)
})

test('the fill never reaches the end by itself', () => {
  const sample = sampleOf({ fraction: 0.99, elapsed: 99, remaining: 1 }, 0)
  expect(targetAt(sample, 10_000)).toBeLessThan(1)
})

test('it eases to the target and never goes back', () => {
  let shown = 0.4
  for (let i = 0; i < 10; i++) shown = step(shown, 0.5, 16)
  expect(shown).toBeGreaterThan(0.4)
  expect(shown).toBeLessThan(0.5)
  for (let i = 0; i < 600; i++) shown = step(shown, 0.5, 16)
  expect(shown).toBe(0.5)
  // A share lower than what is shown (the fill went ahead): it waits.
  expect(step(0.5, 0.45, 16)).toBe(0.5)
})
