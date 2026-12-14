import type { RecordingEvent, Speaker } from '../../api/types'

// The people invited to the event of a recording, as Choose a speaker and the review
// card offer them. Pure: the event comes with the recording and the speakers with their
// emails, so the backend has nothing to work out.

export interface Invitee {
  // Trimmed; null without one, or when it is only the email address again.
  name: string | null
  // Lower case, as the backend keeps a speaker's emails; null without one.
  email: string | null
}

// How a speaker is known to be invited: by the email, a fact, or only by the name,
// a hint (names need not be unique).
export type InvitedBy = 'email' | 'name'

export interface InviteeMatch {
  invitee: Invitee
  // None: no speaker is this invitee yet.
  speakers: { id: string; by: InvitedBy }[]
}

// Names that differ only by case or spaces are the same name.
const nameKey = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase()

// The organizer first, then the attendees, each once.
export function inviteesOf(event: RecordingEvent | null | undefined): Invitee[] {
  if (!event) return []
  const invitees: Invitee[] = []
  for (const person of [...(event.organizer ? [event.organizer] : []), ...event.attendees]) {
    const email = person.email?.trim().toLowerCase() || null
    const named = person.name?.trim().replace(/\s+/g, ' ') || null
    const name = named && named.toLowerCase() !== email ? named : null
    if (!name && !email) continue
    const same = invitees.find(other => (email ? other.email === email : !other.email && other.name !== null && nameKey(other.name) === nameKey(name!)))
    if (!same) invitees.push({ name, email })
    else if (!same.name) same.name = name
  }
  return invitees
}

// Each invitee with the speakers they are: the one with their email, else every named
// speaker with their name.
export function matchInvitees(invitees: readonly Invitee[], speakers: readonly Pick<Speaker, 'id' | 'name' | 'emails'>[]): InviteeMatch[] {
  return invitees.map(invitee => {
    const owner = invitee.email ? speakers.find(speaker => speaker.emails.includes(invitee.email!)) : undefined
    if (owner) return { invitee, speakers: [{ id: owner.id, by: 'email' }] }
    const key = invitee.name ? nameKey(invitee.name) : null
    const namesakes = key ? speakers.filter(speaker => speaker.name && nameKey(speaker.name) === key) : []
    return { invitee, speakers: namesakes.map(speaker => ({ id: speaker.id, by: 'name' as const })) }
  })
}

// One mark per invited speaker; an email match wins over a name match.
export function invitedMarks(matches: readonly InviteeMatch[]): Map<string, InvitedBy> {
  const marks = new Map<string, InvitedBy>()
  for (const { speakers } of matches) {
    for (const { id, by } of speakers) {
      if (marks.get(id) !== 'email') marks.set(id, by)
    }
  }
  return marks
}

// The email to give a speaker chosen from the invitees: the address of an invitee they
// match only by name. Undefined for a speaker known by the email or not invited.
export function emailToAttach(matches: readonly InviteeMatch[], speakerId: string): string | undefined {
  if (invitedMarks(matches).get(speakerId) !== 'name') return undefined
  return matches.find(match => match.invitee.email && match.speakers.some(speaker => speaker.id === speakerId))?.invitee.email ?? undefined
}

const INVITEE_ROW = 'invitee:'

// A row of Choose a speaker for an invitee who is no speaker yet: never a speaker's id.
export const inviteeRowId = (invitee: Invitee) => `${INVITEE_ROW}${invitee.email ?? nameKey(invitee.name!)}`

export const isInviteeRow = (id: string) => id.startsWith(INVITEE_ROW)
