// A speaker named in the search field with @, as in Slack: the word under the caret
// that starts with @ offers the speakers it fits, and a handle written out in full
// is the speaker. Either becomes the Speaker filter and leaves the text.
import { matchesSpeaker, type FilterSpeaker } from '../components/SpeakerFilterMenu/SpeakerFilterMenu'

export interface Mention {
  // [start, end) of the word, its @ included.
  start: number
  end: number
  // What follows the @.
  text: string
}

// The word around the caret, when it starts with @ and the caret is past the @.
export function mentionAt(value: string, caret: number): Mention | null {
  let start = caret
  while (start > 0 && !/\s/.test(value[start - 1])) start--
  let end = caret
  while (end < value.length && !/\s/.test(value[end])) end++
  if (value[start] !== '@' || caret <= start) return null
  return { start, end, text: value.slice(start + 1, end) }
}

// The text with the mention taken out: one space where it stood between two words,
// none at the start, and the caret where it began.
export function withoutMention(value: string, { start, end }: Pick<Mention, 'start' | 'end'>): { value: string; caret: number } {
  const before = value.slice(0, start)
  let after = value.slice(end)
  if (before === '' || /\s$/.test(before)) after = after.replace(/^\s+/, '')
  return { value: before + after, caret: start }
}

// The named speakers a mention fits, by a word of the name or by the handle; one
// whose handle it is exactly comes first.
export function mentionSpeakers(speakers: readonly FilterSpeaker[], text: string): FilterSpeaker[] {
  const exact = text.toLowerCase()
  const fits = speakers.filter(speaker => matchesSpeaker(speaker, text))
  return [...fits.filter(s => s.handle.toLowerCase() === exact), ...fits.filter(s => s.handle.toLowerCase() !== exact)]
}

// A handle written out in full and followed by a space, as typed through or pasted:
// its speaker and the text without it. The case does not matter.
export function completedHandle(value: string, speakers: readonly FilterSpeaker[]): { speaker: FilterSpeaker; value: string; caret: number } | null {
  for (const found of value.matchAll(/(?<=^|\s)@(\S+)(?=\s)/g)) {
    const speaker = speakers.find(s => s.handle.toLowerCase() === found[1].toLowerCase())
    if (speaker) return { speaker, ...withoutMention(value, { start: found.index, end: found.index + found[0].length }) }
  }
  return null
}
