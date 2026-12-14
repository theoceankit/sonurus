import { describe, expect, test } from 'vitest'
import { CANDIDATES, SPEAKERS, SPEAKER_IDS } from '../../api/fixtures/data'
import { chooseSpeakerList, preselectedSpeaker } from './speaker-search'

const { anna, mark, lena, priya, unknown1 } = SPEAKER_IDS
const candidates = CANDIDATES[unknown1].candidates
const list = (changes = {}) => chooseSpeakerList({ speakers: SPEAKERS, candidates, recordingSpeakers: [anna, mark, unknown1], query: '', category: 'all', ...changes })

describe('sections', () => {
  test('all speakers: the matches, then everyone else with a name', () => {
    const { sections } = list()
    expect(sections.map(section => section.title)).toEqual(['Best voice matches', 'Other speakers'])
    expect(sections[0].rows.map(row => row.id)).toEqual([mark, lena, priya])
    expect(sections[1].rows).toHaveLength(10)
    expect(sections[1].rows.map(row => row.id)).not.toContain(mark)
    expect(sections[1].rows.map(row => row.id)).not.toContain(unknown1)
  })

  test('a match shows its percentage and mark, another speaker their recordings', () => {
    const { sections } = list()
    expect(sections[0].rows[0]).toMatchObject({ name: 'Mark Ellis', score: 0.82, suggested: true })
    expect(sections[1].rows.find(row => row.id === anna)).toMatchObject({ usage: '8 recordings' })
    expect(sections[1].rows.find(row => row.name === 'Kate Reyes')).toMatchObject({ usage: '1 recording' })
  })

  test('best voice matches only', () => {
    const { sections } = list({ category: 'best' })
    expect(sections.map(section => section.title)).toEqual(['Best voice matches'])
  })

  test('already in this recording only, those with a name', () => {
    const { sections } = list({ category: 'recording' })
    expect(sections.map(section => section.title)).toEqual(['Already in this recording'])
    expect(sections[0].rows.map(row => row.id)).toEqual([anna, mark])
  })

  test('no candidates: no section for them', () => {
    expect(list({ candidates: [] }).sections.map(section => section.title)).toEqual(['Other speakers'])
  })

  test('a candidate no longer among the speakers is left out', () => {
    const gone = { speaker_id: 'gone', name: 'Gone', score: 0.5, suggested: false }
    expect(list({ candidates: [gone] }).sections[0].title).toBe('Other speakers')
  })
})

describe('counts', () => {
  test('per category', () => {
    expect(list().counts).toEqual({ all: 13, best: 3, invited: 0, recording: 2 })
  })

  test('follow the search', () => {
    expect(list({ query: 'li' }).counts).toEqual({ all: 2, best: 1, invited: 0, recording: 1 })
  })

  test('no results are zeros everywhere', () => {
    const result = list({ query: 'Zoe' })
    expect(result.counts).toEqual({ all: 0, best: 0, invited: 0, recording: 0 })
    expect(result.sections).toEqual([])
  })
})

describe('search', () => {
  const names = (query: string) => list({ query }).sections.flatMap(section => section.rows).map(row => row.name)

  test('matches any part of the name, in any case', () => {
    expect(names('ELLIS')).toEqual(['Mark Ellis'])
    expect(names('ark')).toEqual(['Mark Ellis'])
  })

  test('ignores spaces around the text', () => {
    expect(names('  ellis ')).toEqual(['Mark Ellis'])
  })

  test('speakers with no name never match', () => {
    expect(names('unknown')).toEqual([])
  })

  test('matches the handle too, with or without the @', () => {
    const custom = SPEAKERS.map(s => (s.id === anna ? { ...s, handle: 'annie.p' } : s))
    const found = (query: string) => chooseSpeakerList({ speakers: custom, candidates, recordingSpeakers: [], query, category: 'all' })
      .sections.flatMap(section => section.rows).map(row => row.name)
    expect(found('annie')).toEqual(['Anna Petrova'])
    expect(found(' @Annie.P ')).toEqual(['Anna Petrova'])
    expect(found('@')).toHaveLength(13)
  })

  test('a row carries the handle', () => {
    expect(list().sections[1].rows.find(row => row.id === anna)).toMatchObject({ handle: 'anna.petrova' })
    expect(list().sections[0].rows[0]).toMatchObject({ handle: 'mark.ellis' })
  })
})

describe('preselectedSpeaker', () => {
  test('what the card chose wins', () => {
    expect(preselectedSpeaker(lena, candidates)).toBe(lena)
  })

  test('otherwise the suggested candidate', () => {
    expect(preselectedSpeaker(null, candidates)).toBe(mark)
  })

  test('otherwise nobody', () => {
    expect(preselectedSpeaker(null, [{ ...candidates[0], suggested: false }])).toBe(null)
  })
})

describe('invited to this meeting', () => {
  const zoe = { name: 'Zoe Hart', email: 'zoe@example.com' }
  const invitees = [
    { invitee: { name: 'Anna P', email: 'anna@example.com' }, speakers: [{ id: anna, by: 'email' as const }] },
    { invitee: { name: 'Mark Ellis', email: 'mark@example.com' }, speakers: [{ id: mark, by: 'name' as const }] },
    { invitee: zoe, speakers: [] },
    { invitee: { name: null, email: 'ghost@example.com' }, speakers: [] },
  ]
  const invited = (changes = {}) => list({ invitees, category: 'invited', ...changes })

  test('the invited speakers, then the invitees who are no speaker yet', () => {
    const { sections } = invited()
    expect(sections.map(section => section.title)).toEqual(['Invited speakers', 'Not a speaker yet'])
    expect(sections[0].rows.map(row => [row.id, row.invited])).toEqual([[anna, 'email'], [mark, 'name']])
    expect(sections[1].rows).toEqual([
      expect.objectContaining({ id: 'invitee:zoe@example.com', name: 'Zoe Hart', email: 'zoe@example.com', invitee: zoe }),
      expect.objectContaining({ id: 'invitee:ghost@example.com', name: 'ghost@example.com', email: null }),
    ])
  })

  test('counted with the other categories', () => {
    expect(list({ invitees }).counts).toEqual({ all: 13, best: 3, invited: 4, recording: 2 })
    expect(list().counts.invited).toBe(0)
  })

  test('a search looks at the names and emails of invitees too', () => {
    expect(invited({ query: 'zoe@' }).sections.flatMap(section => section.rows).map(row => row.name)).toEqual(['Zoe Hart'])
    expect(invited({ query: 'ellis' }).sections.flatMap(section => section.rows).map(row => row.name)).toEqual(['Mark Ellis'])
  })

  test('an invited speaker is marked in every category', () => {
    const rows = list({ invitees }).sections.flatMap(section => section.rows)
    expect(rows.find(row => row.id === anna)?.invited).toBe('email')
    expect(rows.find(row => row.id === mark)?.invited).toBe('name')
    expect(rows.find(row => row.id === lena)?.invited).toBeUndefined()
  })

  test('an unnamed speaker is never offered', () => {
    const matches = [{ invitee: zoe, speakers: [{ id: unknown1, by: 'name' as const }] }]
    expect(invited({ invitees: matches }).sections).toEqual([])
  })

  test('no event: nothing here', () => {
    expect(invited({ invitees: [] }).sections).toEqual([])
  })
})
