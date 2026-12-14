import type { Speaker, SpeakerCandidate } from '../../api/types'
import { invitedMarks, inviteeRowId, type Invitee, type InvitedBy, type InviteeMatch } from './invitees'
import { GRAY_COLOR_INDEX } from './new-speaker'

export type SpeakerCategory = 'all' | 'best' | 'invited' | 'recording'

export interface SpeakerChoice {
  id: string
  name: string
  handle?: string | null
  colorIndex: number
  photo?: string | null
  score?: number
  suggested?: boolean
  usage?: string
  invited?: InvitedBy
  // An invitee who is no speaker yet: their email, shown under the name, and who they are.
  email?: string | null
  invitee?: Invitee
}

export interface ChooseSpeakerSection {
  title: string
  rows: SpeakerChoice[]
}

interface ChooseSpeakerQuery {
  speakers: readonly Speaker[]
  candidates: readonly SpeakerCandidate[]
  // Everyone speaking in this recording.
  recordingSpeakers: readonly string[]
  // Who was invited to the event of the recording; none without one.
  invitees?: readonly InviteeMatch[]
  query: string
  category: SpeakerCategory
}

const usage = (recordings: number) => `${recordings} ${recordings === 1 ? 'recording' : 'recordings'}`

const choice = (speaker: Speaker): SpeakerChoice => (
  { id: speaker.id, name: speaker.name!, handle: speaker.handle, colorIndex: speaker.color_index, photo: speaker.photo_url, usage: usage(speaker.transcripts) }
)

// Only speakers with a name can be chosen, and a search looks at the name and the
// handle (a leading @ in it is left out); for an invitee who is no speaker yet, at the
// name and the email. An invited speaker is marked in every category.
export function chooseSpeakerList({ speakers, candidates, recordingSpeakers, invitees = [], query, category }: ChooseSpeakerQuery) {
  const search = query.trim().toLowerCase().replace(/^@+/, '')
  const named = speakers.filter(speaker => !!speaker.name && (speaker.name.toLowerCase().includes(search) || (speaker.handle ?? '').includes(search)))
  const known = new Map(named.map(speaker => [speaker.id, speaker]))
  const marks = invitedMarks(invitees)
  const marked = (row: SpeakerChoice): SpeakerChoice => (marks.has(row.id) ? { ...row, invited: marks.get(row.id) } : row)

  const best = candidates.flatMap((candidate): SpeakerChoice[] => {
    const speaker = known.get(candidate.speaker_id)
    return speaker ? [marked({ id: speaker.id, name: speaker.name!, handle: speaker.handle, colorIndex: speaker.color_index, photo: speaker.photo_url, score: candidate.score, suggested: candidate.suggested })] : []
  })
  const others = named.filter(speaker => !best.some(row => row.id === speaker.id)).map(choice).map(marked)
  const inRecording = named.filter(speaker => recordingSpeakers.includes(speaker.id)).map(choice).map(marked)
  const invitedSpeakers = [...new Set(invitees.flatMap(match => match.speakers.map(speaker => speaker.id)))]
    .flatMap(id => (known.has(id) ? [marked(choice(known.get(id)!))] : []))
  const newInvitees = invitees
    .filter(match => match.speakers.length === 0)
    .map(match => match.invitee)
    .filter(invitee => `${invitee.name ?? ''} ${invitee.email ?? ''}`.toLowerCase().includes(search))
    .map((invitee): SpeakerChoice => ({
      id: inviteeRowId(invitee), name: invitee.name ?? invitee.email!, email: invitee.name ? invitee.email : null, colorIndex: GRAY_COLOR_INDEX, invitee,
    }))

  const sections: ChooseSpeakerSection[] = category === 'recording'
    ? [{ title: 'Already in this recording', rows: inRecording }]
    : category === 'invited'
      ? [{ title: 'Invited speakers', rows: invitedSpeakers }, { title: 'Not a speaker yet', rows: newInvitees }]
      : [
          { title: 'Best voice matches', rows: best },
          ...(category === 'all' ? [{ title: 'Other speakers', rows: others }] : []),
        ]

  return {
    counts: { all: named.length, best: best.length, invited: invitedSpeakers.length + newInvitees.length, recording: inRecording.length },
    sections: sections.filter(section => section.rows.length > 0),
  }
}

export const preselectedSpeaker = (chosen: string | null, candidates: readonly SpeakerCandidate[]) =>
  chosen ?? candidates.find(candidate => candidate.suggested)?.speaker_id ?? null
