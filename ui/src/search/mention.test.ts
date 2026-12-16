import { describe, expect, it } from 'vitest'
import type { FilterSpeaker } from '../components/SpeakerFilterMenu/SpeakerFilterMenu'
import { completedHandle, mentionAt, mentionSpeakers, withoutMention } from './mention'

const ANNA: FilterSpeaker = { id: 'anna', name: 'Anna Petrova', handle: 'anna.petrova', color: 5 }
const ANDERS: FilterSpeaker = { id: 'anders', name: 'Anders Lund', handle: 'anders', color: 2 }
const MARK: FilterSpeaker = { id: 'mark', name: 'Mark Ellis', handle: 'mark', color: 1 }
const SPEAKERS = [ANDERS, ANNA, MARK]

describe('the mention under the caret', () => {
  it('is the word around the caret, when it starts with @', () => {
    expect(mentionAt('@', 1)).toEqual({ start: 0, end: 1, text: '' })
    expect(mentionAt('budget @an', 10)).toEqual({ start: 7, end: 10, text: 'an' })
    expect(mentionAt('budget @an plan', 9)).toEqual({ start: 7, end: 10, text: 'an' })
  })

  it('is none in another word, before its @ or with the caret off it', () => {
    expect(mentionAt('budget', 6)).toBeNull()
    expect(mentionAt('mail@an', 7)).toBeNull()
    expect(mentionAt('@an plan', 0)).toBeNull()
    expect(mentionAt('@an plan', 8)).toBeNull()
    expect(mentionAt('', 0)).toBeNull()
  })
})

describe('the text without it', () => {
  it('keeps the words around, one space between them, the caret where it stood', () => {
    expect(withoutMention('budget @an plan', { start: 7, end: 10 })).toEqual({ value: 'budget plan', caret: 7 })
    expect(withoutMention('@an plan', { start: 0, end: 3 })).toEqual({ value: 'plan', caret: 0 })
    expect(withoutMention('budget @an', { start: 7, end: 10 })).toEqual({ value: 'budget ', caret: 7 })
    expect(withoutMention('@an', { start: 0, end: 3 })).toEqual({ value: '', caret: 0 })
  })
})

describe('the speakers offered', () => {
  it('are those with a word of the name or the handle starting so, an exact handle first', () => {
    expect(mentionSpeakers(SPEAKERS, '').map(s => s.id)).toEqual(['anders', 'anna', 'mark'])
    expect(mentionSpeakers(SPEAKERS, 'an').map(s => s.id)).toEqual(['anders', 'anna'])
    expect(mentionSpeakers(SPEAKERS, 'PETR').map(s => s.id)).toEqual(['anna'])
    expect(mentionSpeakers([ANNA, { ...ANDERS, handle: 'ann' }], 'ann').map(s => s.id)).toEqual(['anders', 'anna'])
    expect(mentionSpeakers(SPEAKERS, 'zed')).toEqual([])
  })
})

describe('a handle written out', () => {
  it('followed by a space is the speaker, taken out of the text', () => {
    expect(completedHandle('@Anna.Petrova budget', SPEAKERS)).toEqual({ speaker: ANNA, value: 'budget', caret: 0 })
    expect(completedHandle('budget @mark ', SPEAKERS)).toEqual({ speaker: MARK, value: 'budget ', caret: 7 })
  })

  it('is not, unfinished, unknown or only the beginning of one', () => {
    expect(completedHandle('budget @mark', SPEAKERS)).toBeNull()
    expect(completedHandle('@nobody budget', SPEAKERS)).toBeNull()
    expect(completedHandle('@ann budget', SPEAKERS)).toBeNull()
    expect(completedHandle('mail@mark budget', SPEAKERS)).toBeNull()
  })
})
