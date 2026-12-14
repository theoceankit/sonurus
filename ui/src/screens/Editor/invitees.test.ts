import { describe, expect, test } from 'vitest'
import type { RecordingEvent, Speaker } from '../../api/types'
import { inviteeRowId, inviteesOf, invitedMarks, matchInvitees } from './invitees'

const event = (organizer: RecordingEvent['organizer'], attendees: RecordingEvent['attendees']): RecordingEvent => ({
  calendar_id: 'c', calendar_name: 'Work', uid: 'u', title: 'Sync', start: '2026-12-01T10:00:00Z', end: '2026-12-01T11:00:00Z',
  organizer, attendees,
})

const speaker = (id: string, name: string | null, emails: string[] = []): Speaker => ({
  id, name, emails, color_index: 0, handle: null, handle_manual: false, photo: null, segments: 0, transcripts: 0, duration_sec: 0, last_seen: '',
})

describe('inviteesOf', () => {
  test('no event, no invitees', () => {
    expect(inviteesOf(null)).toEqual([])
    expect(inviteesOf(undefined)).toEqual([])
  })

  test('the organizer first, then the attendees, emails in lower case and names trimmed', () => {
    const invitees = inviteesOf(event({ name: 'Anna Berg', email: 'Anna@Example.com' }, [
      { name: ' Mark Ellis ', email: 'mark@example.com' },
    ]))
    expect(invitees).toEqual([
      { name: 'Anna Berg', email: 'anna@example.com' },
      { name: 'Mark Ellis', email: 'mark@example.com' },
    ])
  })

  test('someone listed twice is there once, the first with a name kept', () => {
    const invitees = inviteesOf(event({ name: null, email: 'anna@example.com' }, [
      { name: 'Anna Berg', email: 'ANNA@example.com' },
      { name: 'Lena', email: null },
      { name: ' lena ', email: null },
    ]))
    expect(invitees).toEqual([
      { name: 'Anna Berg', email: 'anna@example.com' },
      { name: 'Lena', email: null },
    ])
  })

  test('a name that is only the email address is no name', () => {
    expect(inviteesOf(event(null, [{ name: 'Mark@Example.com', email: 'mark@example.com' }]))).toEqual([
      { name: null, email: 'mark@example.com' },
    ])
  })

  test('someone with neither a name nor an email is left out', () => {
    expect(inviteesOf(event({ name: ' ', email: null }, [{ name: null, email: '' }]))).toEqual([])
  })
})

describe('matchInvitees', () => {
  const anna = speaker('a', 'Anna Berg', ['anna@example.com'])
  const mark = speaker('m', 'Mark Ellis')
  const mark2 = speaker('m2', 'mark  ellis')
  const lena = speaker('l', 'Lena')
  const unnamed = speaker('u', null)

  test('by email first: a fact, whatever the name says', () => {
    const [match] = matchInvitees([{ name: 'Someone Else', email: 'anna@example.com' }], [anna, mark])
    expect(match.speakers).toEqual([{ id: 'a', by: 'email' }])
  })

  test('else by the name, case and spaces aside: a hint, for every speaker with it', () => {
    const [match] = matchInvitees([{ name: 'Mark Ellis', email: 'mark@example.com' }], [anna, mark, mark2, unnamed])
    expect(match.speakers).toEqual([{ id: 'm', by: 'name' }, { id: 'm2', by: 'name' }])
  })

  test('an email of no speaker falls back to the name; nothing matches, no one', () => {
    const matches = matchInvitees([
      { name: 'Lena', email: 'lena@example.com' },
      { name: 'Zoe', email: 'zoe@example.com' },
      { name: null, email: 'nobody@example.com' },
    ], [anna, lena])
    expect(matches.map(match => match.speakers)).toEqual([[{ id: 'l', by: 'name' }], [], []])
  })
})

describe('invitedMarks', () => {
  test('one mark per speaker, an email match over a name match', () => {
    const marks = invitedMarks([
      { invitee: { name: 'Anna Berg', email: 'x@example.com' }, speakers: [{ id: 'a', by: 'name' }] },
      { invitee: { name: 'Anna', email: 'anna@example.com' }, speakers: [{ id: 'a', by: 'email' }] },
      { invitee: { name: 'Mark', email: null }, speakers: [{ id: 'm', by: 'name' }] },
    ])
    expect([...marks]).toEqual([['a', 'email'], ['m', 'name']])
  })
})

test('an invitee row is told apart from a speaker by its id', () => {
  expect(inviteeRowId({ name: 'Zoe', email: 'zoe@example.com' })).toBe('invitee:zoe@example.com')
  expect(inviteeRowId({ name: 'Zoe', email: null })).toBe('invitee:zoe')
})
