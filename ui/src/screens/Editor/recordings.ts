import type { QueueJob, Speaker, TranscriptListItem } from '../../api/types'
import type { StackSpeaker } from '../../components/AvatarStack/AvatarStack'
import type { Weekday } from '../../components/Calendar/calendar-days'
import { speakerColor } from '../../styles/speaker-colors'

export interface RecordingSection {
  title: string
  items: TranscriptListItem[]
}

// created_at is local time, with a UTC offset for a live recording's start and none
// otherwise: either way its first ten characters are the local date.
const dayOf = (createdAt: string, now: Date) => (createdAt ? new Date(`${createdAt.slice(0, 10)}T00:00:00`) : startOfDay(now))
const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate())

// Local midnight of the first day of the week that holds now. It steps back by dates,
// not by hours, so a change of clocks in between moves nothing.
export function startOfWeek(now: Date, firstDay: Weekday): Date {
  const start = startOfDay(now)
  start.setDate(start.getDate() - ((start.getDay() - firstDay + 7) % 7))
  return start
}

export interface GroupOptions {
  // The first day of the week, 0 for Sunday as Date.getDay() counts.
  firstDay: Weekday
  // The pinned recordings, in their order.
  pinnedIds?: readonly number[]
}

// The sections of the sidebar, worked out here: the API has its own (Today, Yesterday,
// Last week or a date). In order, each left out when empty:
// - Pinned: the pinned recordings, in the order given;
// - This week: the others made since local midnight of the first day of the current
//   calendar week, a recording without a date counted as today;
// - Earlier: all the rest.
export function groupRecordings(items: TranscriptListItem[], now: Date, { firstDay, pinnedIds = [] }: GroupOptions): RecordingSection[] {
  const start = startOfWeek(now, firstDay)
  const pinned = pinnedIds.flatMap(id => items.filter(item => item.id === id))
  const rest = items.filter(item => !pinnedIds.includes(item.id))
  const sections: RecordingSection[] = [
    { title: 'Pinned', items: pinned },
    { title: 'This week', items: rest.filter(item => dayOf(item.created_at, now) >= start) },
    { title: 'Earlier', items: rest.filter(item => dayOf(item.created_at, now) < start) },
  ]
  return sections.filter(section => section.items.length > 0)
}

// A row of the sidebar's list: a recording, or a job of the queue.
export type ListRow = { kind: 'recording'; item: TranscriptListItem } | { kind: 'job'; job: QueueJob }

export interface ListSection {
  title: string
  rows: ListRow[]
}

// The jobs of the queue among the sections of groupRecordings(), in the order of the
// queue. A job over a finished recording takes the recording's place, in whichever
// section it is. The others, new files (and a job whose recording is not in the list),
// stand at the top of This week, which comes after Pinned for them alone if it has no
// recordings: a new file's recording is made now, so it stays where its job was.
export function placeJobs(sections: readonly RecordingSection[], jobs: readonly QueueJob[]): ListSection[] {
  const listed = new Set(sections.flatMap(section => section.items.map(item => item.id)))
  const jobOf = new Map(jobs.flatMap(job => (job.transcript_id !== null && listed.has(job.transcript_id) ? [[job.transcript_id, job] as const] : [])))
  const fresh: ListRow[] = jobs.filter(job => job.transcript_id === null || !listed.has(job.transcript_id)).map(job => ({ kind: 'job', job }))
  const result: ListSection[] = sections.map(({ title, items }) => ({
    title,
    rows: items.map((item): ListRow => {
      const job = jobOf.get(item.id)
      return job ? { kind: 'job', job } : { kind: 'recording', item }
    }),
  }))
  if (fresh.length === 0) return result
  const week = result.find(section => section.title === 'This week')
  if (week) week.rows.unshift(...fresh)
  else result.splice(result[0]?.title === 'Pinned' ? 1 : 0, 0, { title: 'This week', rows: fresh })
  return result
}

export function stackSpeakers(speakerIds: string[], speakers: Speaker[]): StackSpeaker[] {
  return speakerIds.map(id => {
    const found = speakers.find(speaker => speaker.id === id)
    return found?.name
      ? { id, name: found.name, color: speakerColor(found.color_index), photo: found.photo_url, title: found.name }
      : { id, kind: 'unknown' }
  })
}

// The notes go with the recording, so a recording that has them says so.
export const deleteRecordingPrompt = (title: string, hasNote = false) => ({
  title: title ? `Delete "${title}"?` : 'Delete this transcript?',
  body: `The transcript${hasNote ? ', its notes' : ''} and its recording made in Sonorus will be deleted. Imported audio files are kept.`,
  warning: 'This cannot be undone.',
})

// Several recordings at once: how many, and the notes if any of them has some.
export const deleteRecordingsPrompt = (count: number, anyNote = false) => ({
  title: `Delete ${count} recordings?`,
  body: `The transcripts${anyNote ? ', their notes' : ''} and their recordings made in Sonorus will be deleted. Imported audio files are kept.`,
  warning: 'This cannot be undone.',
})

// Whether the open recording was deleted, by Delete all data or in another window:
// on the list before and not now. One the list has not had yet, such as a recording
// opened from the toast of a finished job before the list was read again, is not.
export function goneFromList(openId: number | null, before: readonly number[] | null, now: readonly number[]): boolean {
  return openId !== null && !!before?.includes(openId) && !now.includes(openId)
}

// The recordings in the list before and not now; none before the list first loads.
export function leftList(before: readonly number[] | null, now: readonly number[]): number[] {
  return before ? before.filter(id => !now.includes(id)) : []
}
