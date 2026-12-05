import { expect, test } from 'vitest'
import { withTextEvent } from './job-text'
import type { TextFragmentsEvent } from './types'

const piece = (text: string, start: number) => ({ start, end: start + 1, text })
const event = (at: number, texts: string[], reset = false): TextFragmentsEvent => ({
  type: 'text_fragments',
  owner: { job_id: 'job' },
  at,
  reset,
  fragments: texts.map((text, i) => piece(text, at + i)),
})

test('the whole text replaces what there was', () => {
  expect(withTextEvent([piece('old', 0)], event(0, ['a', 'b'], true)).map(p => p.text)).toEqual(['a', 'b'])
})

test('an empty whole text clears it: the job ended', () => {
  expect(withTextEvent([piece('a', 0)], event(0, [], true))).toEqual([])
})

test('new fragments are added at the end', () => {
  const text = withTextEvent(withTextEvent(undefined, event(0, ['a'])), event(1, ['b', 'c']))
  expect(text.map(p => p.text)).toEqual(['a', 'b', 'c'])
})

test('fragments that came with the whole text on connecting are skipped', () => {
  // The window connected while b was being sent: the whole text had a and b already.
  const whole = withTextEvent(undefined, event(0, ['a', 'b'], true))
  expect(withTextEvent(whole, event(1, ['b'])).map(p => p.text)).toEqual(['a', 'b'])
  expect(withTextEvent(whole, event(1, ['b', 'c'])).map(p => p.text)).toEqual(['a', 'b', 'c'])
})
