import type { QueueSnapshot, Speaker, SpeakerUpdate } from '../../api/types'
import { normalizeEmail } from './emails'
import { normalizeHandle } from './handles'

export type SpeakersCategory = 'all' | 'named' | 'unnamed'

const UNNAMED_SPEAKER = 'Unnamed speaker'

// Names that differ only by case or spaces are the same name.
const nameKey = (name: string | null | undefined) => (name ?? '').trim().replace(/\s+/g, ' ').toLowerCase()

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`

export const speakerDisplayName = (speaker: Pick<Speaker, 'name'>) => speaker.name || UNNAMED_SPEAKER

// A search looks at the name and the handle (a leading @ in it is left out), so a
// speaker without a name, who has no handle either, never matches it.
export const inCategory = (speaker: Pick<Speaker, 'name'>, category: SpeakersCategory) =>
  category === 'all' || (category === 'named') === Boolean(speaker.name)

export function filterSpeakers<T extends Pick<Speaker, 'name'> & { handle?: string | null }>(speakers: readonly T[], query: string, category: SpeakersCategory): T[] {
  const typed = nameKey(query)
  const search = typed.replace(/^@+/, '')
  return speakers.filter(speaker => {
    if (!inCategory(speaker, category)) return false
    if (!typed) return true
    return !!speaker.name && (nameKey(speaker.name).includes(search) || (speaker.handle ?? '').includes(search))
  })
}

export function categoryCounts(speakers: readonly Pick<Speaker, 'name'>[]): Record<SpeakersCategory, number> {
  const named = speakers.filter(speaker => speaker.name).length
  return { all: speakers.length, named, unnamed: speakers.length - named }
}

// Speakers whose name another speaker also has. Allowed, since the id is the person,
// but shown so the two can be told apart.
export function duplicateNameIds(speakers: readonly Pick<Speaker, 'id' | 'name'>[]): Set<string> {
  const byName = new Map<string, string[]>()
  for (const { id, name } of speakers) {
    if (!name) continue
    const key = nameKey(name)
    byName.set(key, [...(byName.get(key) ?? []), id])
  }
  return new Set([...byName.values()].filter(ids => ids.length > 1).flat())
}

// How much a speaker is heard: the recordings and the time, as separate values.
export function speakerUsage({ transcripts, duration_sec: seconds }: Pick<Speaker, 'transcripts' | 'duration_sec'>) {
  return transcripts ? { recordings: plural(transcripts, 'recording'), time: seconds } : { recordings: 'Not in any recording', time: null }
}

// A speaker with no segments has no voice profile to lose either.
export function deleteSpeakerPrompt({ name, segments, transcripts }: Pick<Speaker, 'name' | 'segments' | 'transcripts'>) {
  return {
    title: name ? `Delete "${name}"?` : 'Delete this speaker?',
    body: segments
      ? `${plural(segments, 'segment')} in ${plural(transcripts, 'recording')} will become Unassigned. The voice profile is removed, so this speaker will no longer be recognized in new recordings. This cannot be undone.`
      : 'This speaker is removed. This cannot be undone.',
  }
}

type MergeSide = Pick<Speaker, 'name' | 'handle' | 'photo' | 'segments' | 'transcripts'>

const quotedName = ({ name }: Pick<Speaker, 'name'>) => (name ? `"${name}"` : UNNAMED_SPEAKER)

const listed = (items: string[]) => (items.length < 3 ? items.join(' and ') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`)

// What a merge does, as POST /speakers/{id}/merge does it: the segments go to into,
// who keeps who they are or, without a name, takes from's.
export function mergeSpeakerPrompt(from: MergeSide, into: MergeSide) {
  const target = quotedName(into)
  const moved = from.segments
    ? `${plural(from.segments, 'segment')} in ${plural(from.transcripts, 'recording')} ${from.segments === 1 ? 'moves' : 'move'} to ${target}, whose voice profile is worked out again from all of them.`
    : `${quotedName(from)} is in no recording.`
  let identity = ''
  if (from.name && !into.name) {
    identity = ` ${target} takes the name ${listed([quotedName(from), ...(from.handle ? [`@${from.handle}`] : []), 'the colour', ...(from.photo ? ['the photo'] : [])])}.`
  } else if (from.name) {
    identity = ` ${listed([quotedName(from), ...(from.handle ? [`@${from.handle}`] : []), ...(from.photo ? ['the photo'] : [])])} are removed.`
  }
  return {
    title: `Merge ${quotedName(from)} into ${target}?`,
    body: `${moved}${identity} This cannot be undone.`,
  }
}

// Why a speaker cannot be deleted or merged now, or null. A running job holds its own copy
// of the voices and would write the speaker back when it saves; the backend refuses too.
export function deleteBlockReason(queue: Pick<QueueSnapshot, 'running_job_id' | 'recording'> | undefined): string | null {
  if (queue?.running_job_id) return 'Pause the transcription queue first.'
  if (queue?.recording) return 'Stop the recording first.'
  return null
}

// Who to show after a speaker leaves the list: the next one, else the one before.
export function speakerAfter(ids: readonly string[], gone: string): string | null {
  const at = ids.indexOf(gone)
  if (at === -1) return null
  return ids[at + 1] ?? ids[at - 1] ?? null
}

// When a speaker was last heard: 4 Oct 2026.
export function formatLastSeen(iso: string): string {
  const date = new Date(iso)
  if (!iso || Number.isNaN(date.getTime())) return 'Never'
  return `${date.getDate()} ${date.toLocaleDateString('en-US', { month: 'short' })} ${date.getFullYear()}`
}

// What the card holds until Save: the name, handle and emails as edited, of one speaker.
// The colour is not here: the Avatar window keeps it at once. handle is null until the
// handle field is typed in: the card then shows the handle the backend gives, which
// follows the name unless it was set by hand. emails is null until one is added or
// removed; email is what the email field holds, not added yet.
export interface SpeakerDraft {
  id: string
  name: string
  handle: string | null
  emails: string[] | null
  email: string
}

type Saved = Pick<Speaker, 'id' | 'name' | 'handle' | 'handle_manual' | 'emails'>

export const speakerDraft = (speaker: Saved): SpeakerDraft => ({ id: speaker.id, name: speaker.name ?? '', handle: null, emails: null, email: '' })

// What Save sends for the handle, or undefined: one typed that differs from the saved
// one, or '' to go back to the one made from the name when it was set by hand.
function handleChange(draft: SpeakerDraft, saved: Saved): string | undefined {
  if (draft.handle === null) return undefined
  const handle = normalizeHandle(draft.handle)
  if (!handle) return saved.handle_manual ? '' : undefined
  return handle !== saved.handle ? handle : undefined
}

// The emails as Save would leave them: the list as edited and the one typed, if any.
export function draftEmails(draft: SpeakerDraft, saved: Saved): string[] {
  const emails = draft.emails ?? saved.emails
  const typed = normalizeEmail(draft.email)
  return typed && !emails.includes(typed) ? [...emails, typed].sort() : emails
}

// What Save sends for the emails, or undefined when they are the ones saved.
function emailsChange(draft: SpeakerDraft, saved: Saved): string[] | undefined {
  const emails = draftEmails(draft, saved)
  const same = emails.length === saved.emails.length && emails.every(email => saved.emails.includes(email))
  return same ? undefined : emails
}

// Anything edited, a blank name too: Cancel and the question on leaving cover it.
export const draftDirty = (draft: SpeakerDraft, saved: Saved) =>
  draft.name.trim() !== (saved.name ?? '') || handleChange(draft, saved) !== undefined || emailsChange(draft, saved) !== undefined

// What Save sends, or null when there is nothing it can send. A blank name is not
// saved: a speaker keeps the name they had.
export function draftChanges(draft: SpeakerDraft, saved: Saved): SpeakerUpdate | null {
  const name = draft.name.trim()
  if (!name && saved.name) return null
  const update: SpeakerUpdate = {}
  if (name && name !== saved.name) update.name = name
  const handle = handleChange(draft, saved)
  if (handle !== undefined) update.handle = handle
  const emails = emailsChange(draft, saved)
  if (emails !== undefined) update.emails = emails
  return Object.keys(update).length ? update : null
}
