// GET /search on fixtures: close enough to the backend for stories and tests, not its
// query language. Words are found by their beginning, Ё as Е; quotes, operators and
// brackets only count as the backend's refusals do.
import { ApiError, type SearchParams } from '../client'
import type { NoteDocument, SearchHit, SearchResponse, Speaker, Transcript, TranscriptListItem } from '../types'

interface SearchData {
  transcripts: readonly TranscriptListItem[]
  details: readonly Transcript[]
  speakers: readonly Speaker[]
  notes: ReadonlyMap<number, NoteDocument>
}

const OPERATORS = new Set(['AND', 'OR', 'NOT'])
const fold = (text: string) => text.toLowerCase().replaceAll('ё', 'е')

// The words of a query to look for, or the backend's refusal.
function queryWords(q: string): string[] {
  const query = q.trim()
  if (query.length < 2) throw new ApiError(400, 'The query is too short: type at least two characters')
  if ((query.match(/"/g) ?? []).length % 2) throw new ApiError(400, 'A quote is not closed: close it or remove it')
  const words = query.replace(/[()"]/g, ' ').split(/\s+/).filter(word => word && !OPERATORS.has(word)).map(fold)
  if (words.length === 0) throw new ApiError(400, 'An operator needs words on both sides: add them or remove it')
  return words
}

// [start, end) of every word of the text that starts with one of the words.
function matches(text: string, words: readonly string[]): number[][] {
  const ranges: number[][] = []
  for (const found of text.matchAll(/[\p{L}\p{N}]+/gu)) {
    if (words.some(word => fold(found[0]).startsWith(word))) ranges.push([found.index, found.index + found[0].length])
  }
  return ranges
}

// The non-empty text blocks of a note, as the backend indexes them.
function noteBlocks(doc: NoteDocument, nameOf: (id: string) => string | undefined): string[] {
  const blocks: string[] = []
  const inline = (node: Record<string, unknown>): string => {
    const attrs = (node.attrs ?? {}) as Record<string, unknown>
    if (node.type === 'text') return String(node.text ?? '')
    if (node.type === 'hardBreak') return ' '
    if (node.type === 'mention') return (attrs.id ? nameOf(String(attrs.id)) : undefined) ?? String(attrs.label ?? '')
    return ((node.content ?? []) as Record<string, unknown>[]).map(inline).join('')
  }
  const walk = (node: Record<string, unknown>) => {
    if (['paragraph', 'heading', 'codeBlock'].includes(String(node.type))) {
      const text = inline(node).split(/\s+/).filter(Boolean).join(' ')
      if (text) blocks.push(text)
      return
    }
    for (const child of (node.content ?? []) as Record<string, unknown>[]) walk(child)
  }
  walk(doc as unknown as Record<string, unknown>)
  return blocks
}

const blankHit = { start: null, end: null, speaker_id: null, speaker_name: null, speaker_handle: null, unassigned: false, block: null }

export function fixtureSearch(data: SearchData, { q = '', speaker, from, to, sort = 'relevance', limit = 20, offset = 0 }: SearchParams): SearchResponse {
  // Without words, filters alone list the recordings they keep, newest first.
  const alone = q.trim().length < 2 && !!(speaker || from || to)
  const words = alone ? [] : queryWords(q)
  const handle = speaker?.replace(/^@/, '').toLowerCase()
  const filterSpeaker = handle ? data.speakers.find(s => s.handle?.toLowerCase() === handle) : undefined
  if (handle && !filterSpeaker) throw new ApiError(400, `No speaker has the handle @${handle}`)
  for (const day of [from, to]) {
    if (day && !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new ApiError(400, `${day} is not a date: write it as YYYY-MM-DD`)
  }
  if (from && to && from > to) throw new ApiError(400, 'From is after to: swap them')
  const nameOf = (id: string) => data.speakers.find(s => s.id === id)?.name ?? undefined

  const found = data.details.flatMap(detail => {
    const item = data.transcripts.find(t => t.id === detail.id)
    const createdAt = item?.created_at ?? ''
    const day = createdAt.slice(0, 10)
    if ((from && day < from) || (to && day > to)) return []
    const spoke = (id: string | null) => !filterSpeaker || id === filterSpeaker.id
    if (filterSpeaker && !detail.segments.some(s => !s.unassigned && spoke(s.speaker_resolved ?? s.speaker_raw))) return []
    const hits: SearchHit[] = []
    const title = item?.title ?? detail.title ?? ''
    const inTitle = matches(title, words)
    if (inTitle.length) hits.push({ ...blankHit, kind: 'title', snippet: title, highlights: inTitle })
    for (const segment of detail.segments) {
      const id = segment.unassigned ? null : segment.speaker_resolved ?? segment.speaker_raw
      if (!spoke(id)) continue
      const ranges = matches(segment.text, words)
      if (!ranges.length) continue
      const named = data.speakers.find(s => s.id === id)
      hits.push({
        ...blankHit, kind: 'segment', snippet: segment.text, highlights: ranges, start: segment.start, end: segment.end,
        speaker_id: named ? named.id : id, speaker_name: named?.name ?? null, speaker_handle: named?.handle ?? null, unassigned: id === null,
      })
    }
    const note = data.notes.get(detail.id)
    noteBlocks(note ?? { type: 'doc' }, nameOf).forEach((text, block) => {
      const ranges = matches(text, words)
      if (ranges.length) hits.push({ ...blankHit, kind: 'note', snippet: text, highlights: ranges, block })
    })
    const duration = detail.segments.reduce((end, s) => Math.max(end, s.end), 0)
    if (alone) return [{ recording_id: detail.id, title, created_at: createdAt, duration_sec: duration, hit_count: 0, hits: [] }]
    if (!hits.length) return []
    return [{ recording_id: detail.id, title, created_at: createdAt, duration_sec: duration, hit_count: hits.length, hits: hits.slice(0, 3) }]
  }).sort((a, b) => b.created_at.localeCompare(a.created_at) || b.recording_id - a.recording_id)
  // Relevance, roughly: more hits first, as the backend weighs them against length.
  if (sort === 'relevance' && !alone) found.sort((a, b) => b.hit_count - a.hit_count)

  const speakers = data.speakers
    .filter(s => s.name && (words.some(word => fold(s.handle ?? '').startsWith(word) || fold(s.name!).split(/\s+/).some(part => part.startsWith(word)))))
    .sort((a, b) => a.name!.localeCompare(b.name!))
    .slice(0, 10)
    .map(s => ({ id: s.id, name: s.name!, handle: s.handle ?? null }))

  return {
    recordings: found.slice(offset, offset + limit),
    speakers,
    total_hits: found.reduce((sum, r) => sum + r.hit_count, 0),
    total_recordings: found.length,
  }
}
