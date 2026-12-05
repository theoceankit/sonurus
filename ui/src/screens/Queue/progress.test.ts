import { expect, test } from 'vitest'
import { elapsedText, remainingShort, remainingSpoken } from './progress'

test('how long a job has run reads as a person would say it', () => {
  expect(elapsedText(0)).toBe('0s')
  expect(elapsedText(4.9)).toBe('4s')
  expect(elapsedText(59)).toBe('59s')
  expect(elapsedText(60)).toBe('1m 0s')
  expect(elapsedText(72)).toBe('1m 12s')
  expect(elapsedText(3599)).toBe('59m 59s')
  expect(elapsedText(3600)).toBe('1h 0m')
  expect(elapsedText(3600 + 4 * 60 + 30)).toBe('1h 4m')
})

test('the time left at the end of a row, short, and as a screen reader says it', () => {
  expect(remainingShort(null)).toBeNull()
  expect(remainingShort(30)).toBe('<1 min')
  expect(remainingShort(185)).toBe('3 min')
  expect(remainingShort(80 * 60)).toBe('1 h 20 min')
  expect(remainingSpoken(30)).toBe('less than a minute left')
  expect(remainingSpoken(185)).toBe('about 3 min left')
})
