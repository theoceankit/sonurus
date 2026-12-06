import type { JSONContent } from '@tiptap/react'
import { wordSpans } from '../../api/highlight-words'
import type { Highlight, Segment } from '../../api/types'
import { formatClock } from '../../media/timeline'
import type { ExportFormat, ExportSpeakerLabel } from '../../platform/electron-api'
import type { TranscriptTurn, TurnSpeaker } from './transcript'

export interface ExportSource {
  title: string
  language: string
  turns: readonly TranscriptTurn[]
  // False for a recording transcribed without speakers: its paragraphs go alone, with
  // no turn heads, and JSON has speaker null.
  diarized?: boolean
  // The note as Markdown, null for a recording without one. Left out, notes are not exported.
  note?: string | null
  // In reading order. Left out, highlights are not exported.
  highlights?: readonly Highlight[]
  // False for the note alone: the title and the note, with no turns and nothing of them.
  transcript?: boolean
}

export interface ExportOptions {
  timestamps: boolean
  speakers: boolean
  // By name unless asked for the handle.
  speakerLabel?: ExportSpeakerLabel
}

// Only a named speaker has a handle: Unknown speaker N and Unassigned stay as they are.
const labelOf = (speaker: TurnSpeaker, as: ExportSpeakerLabel = 'name') => (as === 'handle' && speaker.handle ? `@${speaker.handle}` : speaker.name)

const blocks = (...parts: (string | null | undefined | false)[]) => `${parts.filter(Boolean).join('\n\n')}\n`

const wordsOf = (text: string, first: number, last: number) => {
  const spans = wordSpans(text)
  return spans[first] && spans[last] ? text.slice(spans[first][0], spans[last][1]) : ''
}

// A highlight as an export lists it: where it starts (the paragraph and its turn, as
// words have no times) and its words, the pieces joined with a space.
function locate(turns: readonly TranscriptTurn[], highlights: readonly Highlight[]) {
  const at = new Map<number, { segment: Segment; turn: TranscriptTurn }>()
  for (const turn of turns) for (const segment of turn.segments) at.set(segment.start, { segment, turn })
  return highlights.flatMap(highlight => {
    const first = highlight.pieces[0] && at.get(highlight.pieces[0].segment_start)
    if (!first) return []
    const text = highlight.pieces.map(piece => {
      const segment = at.get(piece.segment_start)?.segment
      return segment ? wordsOf(segment.text, piece.first_word, piece.last_word) : ''
    }).filter(Boolean).join(' ')
    return [{ highlight, start: first.segment.start, turn: first.turn, text }]
  })
}

// The text of each segment with its highlighted words between == and ==, and the
// footnote of a comment after a highlight's last piece; the footnotes in their order.
function markdownMarks(highlights: readonly Highlight[]) {
  const pieces = new Map<number, { first: number; last: number; note: number | null }[]>()
  const notes: string[] = []
  for (const highlight of highlights) {
    const note = highlight.comment ? notes.push(highlight.comment) : null
    highlight.pieces.forEach((piece, i) => {
      const list = pieces.get(piece.segment_start) ?? []
      list.push({ first: piece.first_word, last: piece.last_word, note: i === highlight.pieces.length - 1 ? note : null })
      pieces.set(piece.segment_start, list)
    })
  }
  const text = (segment: Segment) => {
    let result = segment.text
    const spans = wordSpans(segment.text)
    // From the end, so the places before stay right.
    for (const { first, last, note } of [...(pieces.get(segment.start) ?? [])].sort((a, b) => b.first - a.first)) {
      if (!spans[first] || !spans[last]) continue
      const [a, b] = [spans[first][0], spans[last][1]]
      result = `${result.slice(0, a)}==${result.slice(a, b)}==${note ? `[^${note}]` : ''}${result.slice(b)}`
    }
    return result
  }
  // A footnote goes on with its lines indented, its paragraphs too.
  const footnotes = notes.map((comment, i) => `[^${i + 1}]: ${comment.split('\n').map((line, j) => (j === 0 || !line ? line : `    ${line}`)).join('\n')}`)
  return { text, footnotes }
}

function exportText({ title, turns, note, diarized = true, highlights }: ExportSource, { timestamps, speakers, speakerLabel }: ExportOptions): string {
  const body = turns.map(turn => {
    const head = diarized && [speakers && labelOf(turn.speaker, speakerLabel), timestamps && formatClock(turn.start)].filter(Boolean).join(' ')
    return [...(head ? [head] : []), ...turn.segments.map(segment => segment.text)].join('\n')
  })
  // Each highlight as [12:34] Speaker: "words", its comment under it.
  const listed = locate(turns, highlights ?? []).map(({ highlight, start, turn, text }) => {
    const head = [
      timestamps && `[${formatClock(start)}]`,
      diarized && speakers && `${labelOf(turn.speaker, speakerLabel)}:`,
      `"${text}"`,
    ].filter(Boolean).join(' ')
    return highlight.comment ? `${head}\n${highlight.comment}` : head
  })
  return blocks(title, ...body, listed.length > 0 && `Highlights\n\n${listed.join('\n\n')}`, note && `Notes\n\n${note}`)
}

// A paragraph of Markdown ends at an empty line: one line each would run together.
function exportMarkdown({ title, turns, note, diarized = true, highlights }: ExportSource, { timestamps, speakers, speakerLabel }: ExportOptions): string {
  const marks = markdownMarks(highlights ?? [])
  const body = turns.flatMap(turn => {
    const head = diarized && [speakers && `**${labelOf(turn.speaker, speakerLabel)}**`, timestamps && `[${formatClock(turn.start)}]`].filter(Boolean).join(' ')
    return [...(head ? [head] : []), ...turn.segments.map(marks.text)]
  })
  return blocks(`# ${title}`, ...body, marks.footnotes.join('\n\n'), note && `# Notes\n\n${note}`)
}

// A switched-off option takes its fields out, speaker is null without speakers; "note" is there only with notes on.
function exportJson({ title, language, turns, note, diarized = true, highlights }: ExportSource, { timestamps, speakers, speakerLabel }: ExportOptions): string {
  const segments = turns.flatMap(turn => turn.segments.map(segment => ({
    ...(timestamps && { start: segment.start, end: segment.end }),
    ...(speakers && { speaker: diarized ? labelOf(turn.speaker, speakerLabel) : null }),
    text: segment.text,
  })))
  // "highlights" is there only with highlights on, as "note" with notes.
  const listed = highlights && locate(turns, highlights).map(({ highlight, start, turn, text }) => ({
    ...(timestamps && { start }),
    ...(speakers && { speaker: diarized ? labelOf(turn.speaker, speakerLabel) : null }),
    text,
    comment: highlight.comment,
  }))
  return `${JSON.stringify({ title, language, segments, ...(listed && { highlights: listed }), ...(note !== undefined && { note }) }, null, 2)}\n`
}

// In Markdown the note stands under its own "# Notes", so its headings go one level below it.
export function headingsBelowNotes(node: JSONContent): JSONContent {
  return {
    ...node,
    ...(node.type === 'heading' && { attrs: { ...node.attrs, level: (node.attrs?.level ?? 1) + 1 } }),
    ...(node.content && { content: node.content.map(headingsBelowNotes) }),
  }
}

const BUILDERS: Record<ExportFormat, (source: ExportSource, options: ExportOptions) => string> = {
  txt: exportText,
  md: exportMarkdown,
  json: exportJson,
}

// The note alone stands under the title as it was written, with no heading of its own.
const NOTE_ALONE: Record<ExportFormat, (source: ExportSource) => string> = {
  txt: ({ title, note }) => blocks(title, note),
  md: ({ title, note }) => blocks(`# ${title}`, note),
  json: ({ title, language, note }) => `${JSON.stringify({ title, language, note: note ?? null }, null, 2)}\n`,
}

export const exportContent = (format: ExportFormat, source: ExportSource, options: ExportOptions) =>
  (source.transcript === false ? NOTE_ALONE[format](source) : BUILDERS[format](source, options))
