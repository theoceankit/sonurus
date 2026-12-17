import { describe, expect, test } from 'vitest'
import type { Segment, Speaker } from '../../api/types'
import { buildTurns, transcriptText } from './transcript'
import { exportContent, headingsBelowNotes, type ExportOptions, type ExportSource } from './transcript-export'

const segment = (start: number, text: string, change: Partial<Segment> = {}): Segment => ({
  start, end: start + 2, text, speaker_raw: 'SPEAKER_00', speaker_resolved: null, unassigned: false, speaker_edited: false, text_edited: false, ...change,
})
const speakers = [
  { id: 'anna', name: 'Anna', handle: 'anna.p', color_index: 0 },
  { id: 'mark', name: 'Mark', handle: 'mark', color_index: 1 },
] as Speaker[]
const segments = [
  segment(0, 'Hello.', { speaker_resolved: 'anna' }),
  segment(2, 'Second line.', { speaker_resolved: 'anna' }),
  segment(65, 'Hi.', { speaker_resolved: 'mark' }),
  segment(70, 'Who is this?', { speaker_raw: 'SPEAKER_01' }),
  segment(75, 'Gone.', { speaker_resolved: 'anna', unassigned: true }),
]
const source: ExportSource = { title: 'Weekly sync', language: 'en', turns: buildTurns(segments, speakers) }
const all = { timestamps: true, speakers: true }
const exportContents = (from: ExportSource, options: ExportOptions) => ({
  txt: exportContent('txt', from, options),
  md: exportContent('md', from, options),
  json: exportContent('json', from, options),
})

describe('txt', () => {
  test('with everything on it reads as Copy transcript', () => {
    expect(exportContents(source, all).txt).toBe(`${transcriptText(source.title, source.turns)}\n`)
  })

  test('takes out the time, the speaker, or both', () => {
    const short = { ...source, turns: source.turns.slice(0, 2) }
    expect(exportContents(short, { timestamps: false, speakers: true }).txt).toBe('Weekly sync\n\nAnna\nHello.\nSecond line.\n\nMark\nHi.\n')
    expect(exportContents(short, { timestamps: true, speakers: false }).txt).toBe('Weekly sync\n\n00:00\nHello.\nSecond line.\n\n01:05\nHi.\n')
    expect(exportContents(short, { timestamps: false, speakers: false }).txt).toBe('Weekly sync\n\nHello.\nSecond line.\n\nHi.\n')
  })

  test('the note closes it', () => {
    expect(exportContents({ ...source, turns: [], note: '- [ ] Call back' }, all).txt).toBe('Weekly sync\n\nNotes\n\n- [ ] Call back\n')
  })
})

describe('md', () => {
  const short = { ...source, turns: source.turns.slice(0, 1) }

  test('a title, a turn under its speaker and time, a paragraph per segment', () => {
    expect(exportContents(short, all).md).toBe('# Weekly sync\n\n**Anna** [00:00]\n\nHello.\n\nSecond line.\n')
  })

  test('takes out the time, the speaker, or both', () => {
    expect(exportContents(short, { timestamps: false, speakers: true }).md).toBe('# Weekly sync\n\n**Anna**\n\nHello.\n\nSecond line.\n')
    expect(exportContents(short, { timestamps: true, speakers: false }).md).toBe('# Weekly sync\n\n[00:00]\n\nHello.\n\nSecond line.\n')
    expect(exportContents(short, { timestamps: false, speakers: false }).md).toBe('# Weekly sync\n\nHello.\n\nSecond line.\n')
  })

  test('the note closes it, and an empty one adds nothing', () => {
    expect(exportContents({ ...short, note: '**Done**' }, all).md).toMatch(/Second line\.\n\n# Notes\n\n\*\*Done\*\*\n$/)
    expect(exportContents({ ...short, note: null }, all).md).not.toContain('Notes')
  })
})

describe('json', () => {
  const parsed = (change: Partial<ExportSource> = {}, options = all) => JSON.parse(exportContents({ ...source, ...change }, options).json)

  test('each segment under its effective speaker, as the Editor labels them', () => {
    const data = parsed()
    expect(data.title).toBe('Weekly sync')
    expect(data.language).toBe('en')
    expect(data.segments.map((row: { speaker: string }) => row.speaker)).toEqual(['Anna', 'Anna', 'Mark', 'Unknown speaker 1', 'Unassigned'])
    expect(data.segments[2]).toEqual({ start: 65, end: 67, speaker: 'Mark', text: 'Hi.' })
  })

  test('a switched-off option takes its fields out', () => {
    expect(parsed({}, { timestamps: false, speakers: true }).segments[0]).toEqual({ speaker: 'Anna', text: 'Hello.' })
    expect(parsed({}, { timestamps: true, speakers: false }).segments[0]).toEqual({ start: 0, end: 2, text: 'Hello.' })
    expect(parsed({}, { timestamps: false, speakers: false }).segments[0]).toEqual({ text: 'Hello.' })
  })

  test('"note" is there only with notes on', () => {
    expect('note' in parsed()).toBe(false)
    expect(parsed({ note: null }).note).toBeNull()
    expect(parsed({ note: 'Text' }).note).toBe('Text')
  })
})

describe('a recording without speakers', () => {
  const quiet = [segment(3, 'Or is it right?', { unassigned: true }), segment(65, 'It is.', { unassigned: true })]
  const plain: ExportSource = { title: 'Call', language: 'en', turns: buildTurns(quiet, speakers), diarized: false }
  const byHandle = { ...all, speakerLabel: 'handle' as const }

  test('txt has the paragraphs alone, as Copy transcript', () => {
    expect(exportContents(plain, all).txt).toBe('Call\n\nOr is it right?\nIt is.\n')
    expect(exportContents(plain, all).txt).toBe(`${transcriptText(plain.title, plain.turns, false)}\n`)
  })

  test('md has the paragraphs alone', () => {
    expect(exportContents(plain, all).md).toBe('# Call\n\nOr is it right?\n\nIt is.\n')
  })

  test('json keeps the times and has no speaker: null', () => {
    const rows = JSON.parse(exportContents(plain, byHandle).json).segments
    expect(rows).toEqual([
      { start: 3, end: 5, speaker: null, text: 'Or is it right?' },
      { start: 65, end: 67, speaker: null, text: 'It is.' },
    ])
    expect(JSON.parse(exportContents(plain, { timestamps: true, speakers: false }).json).segments[0]).toEqual({ start: 3, end: 5, text: 'Or is it right?' })
  })

  test('the settings for time and speakers change nothing in txt and md', () => {
    for (const options of [all, byHandle, { timestamps: true, speakers: false }, { timestamps: false, speakers: true }]) {
      const { txt, md } = exportContents(plain, options)
      expect(txt).toBe('Call\n\nOr is it right?\nIt is.\n')
      expect(md).toBe('# Call\n\nOr is it right?\n\nIt is.\n')
    }
  })
})

describe('speakers by handle', () => {
  const byHandle = { ...all, speakerLabel: 'handle' as const }

  test('a named speaker is @handle in every format', () => {
    const short = { ...source, turns: source.turns.slice(0, 1) }
    const { txt, md, json } = exportContents(short, byHandle)
    expect(txt).toContain('@anna.p 00:00')
    expect(md).toContain('**@anna.p** [00:00]')
    expect(JSON.parse(json).segments[0].speaker).toBe('@anna.p')
  })

  test('Unknown speaker and Unassigned have no handle and keep their label', () => {
    const labels = JSON.parse(exportContents(source, byHandle).json).segments.map((row: { speaker: string }) => row.speaker)
    expect(labels).toEqual(['@anna.p', '@anna.p', '@mark', 'Unknown speaker 1', 'Unassigned'])
  })

  test('a named speaker with no handle keeps the name', () => {
    const turns = buildTurns([segment(0, 'Hi.', { speaker_resolved: 'bo' })], [{ id: 'bo', name: 'Bo', handle: null, color_index: 2 }] as unknown as Speaker[])
    expect(exportContents({ ...source, turns }, byHandle).txt).toContain('Bo 00:00')
  })
})

describe('headingsBelowNotes', () => {
  const heading = (level: number, text: string) => ({ type: 'heading', attrs: { level }, content: [{ type: 'text', text }] })

  test('every heading goes one level down, in a quote too, and the rest stays', () => {
    const paragraph = { type: 'paragraph', content: [{ type: 'text', text: '# Not a heading' }] }
    const doc = { type: 'doc', content: [heading(1, 'One'), heading(3, 'Three'), paragraph, { type: 'blockquote', content: [heading(2, 'Two')] }] }
    expect(headingsBelowNotes(doc)).toEqual({ type: 'doc', content: [heading(2, 'One'), heading(4, 'Three'), paragraph, { type: 'blockquote', content: [heading(3, 'Two')] }] })
    expect(doc.content[0]).toEqual(heading(1, 'One'))
  })
})

describe('highlights', () => {
  // "Hello. Second" across Anna's two paragraphs, with a comment of two paragraphs;
  // "Who is" of the unknown speaker without one.
  const highlights = [
    { id: 1, comment: 'Greeting\n\nand more', pieces: [{ segment_start: 0, first_word: 0, last_word: 0 }, { segment_start: 2, first_word: 0, last_word: 0 }] },
    { id: 2, comment: null, pieces: [{ segment_start: 70, first_word: 0, last_word: 1 }] },
  ]
  const marked = { ...source, highlights, note: 'Remember' }

  test('Markdown marks them between == and gives the comments as footnotes before the note', () => {
    expect(exportContents(marked, all).md).toBe([
      '# Weekly sync', '**Anna** [00:00]', '==Hello.==', '==Second==[^1] line.', '**Mark** [01:05]', 'Hi.',
      '**Unknown speaker 1** [01:10]', '==Who is== this?', '**Unassigned** [01:15]', 'Gone.',
      '[^1]: Greeting\n\n    and more', '# Notes\n\nRemember',
    ].join('\n\n') + '\n')
  })

  test('plain text keeps the words and lists the highlights at the end, before the note', () => {
    expect(exportContents(marked, all).txt).toMatch(/\nGone\.\n\nHighlights\n\n\[00:00\] Anna: "Hello\. Second"\nGreeting\n\nand more\n\n\[01:10\] Unknown speaker 1: "Who is"\n\nNotes\n\nRemember\n$/)
  })

  test('the time and the speaker of a highlight follow Timestamps and Speaker labels', () => {
    const one = { ...source, highlights: [highlights[1]] }
    expect(exportContents(one, { timestamps: false, speakers: true }).txt).toMatch(/Highlights\n\nUnknown speaker 1: "Who is"\n$/)
    expect(exportContents(one, { timestamps: true, speakers: false }).txt).toMatch(/Highlights\n\n\[01:10\] "Who is"\n$/)
    expect(exportContents(one, { timestamps: false, speakers: false }).txt).toMatch(/Highlights\n\n"Who is"\n$/)
    expect(exportContents(one, { ...all, speakerLabel: 'handle' }).json).toContain('"speaker": "Unknown speaker 1"')
    expect(exportContents({ ...source, highlights: [highlights[0]] }, { ...all, speakerLabel: 'handle' }).txt).toContain('[00:00] @anna.p: "Hello. Second"')
  })

  test('JSON has a list of them with the fields of the options', () => {
    expect(JSON.parse(exportContents(marked, all).json).highlights).toEqual([
      { start: 0, speaker: 'Anna', text: 'Hello. Second', comment: 'Greeting\n\nand more' },
      { start: 70, speaker: 'Unknown speaker 1', text: 'Who is', comment: null },
    ])
    expect(JSON.parse(exportContents(marked, { timestamps: false, speakers: false }).json).highlights[1]).toEqual({ text: 'Who is', comment: null })
  })

  test('a recording without speakers has none in its highlights', () => {
    const plain = { ...source, diarized: false, highlights: [highlights[1]] }
    expect(exportContents(plain, all).txt).toMatch(/Highlights\n\n\[01:10\] "Who is"\n$/)
    expect(JSON.parse(exportContents(plain, all).json).highlights[0].speaker).toBeNull()
  })

  test('none, or Highlights off, leave the export as it was', () => {
    const off = exportContents(source, all)
    expect(exportContents({ ...source, highlights: [] }, all).txt).toBe(off.txt)
    expect(exportContents({ ...source, highlights: [] }, all).md).toBe(off.md)
    expect(JSON.parse(exportContents({ ...source, highlights: [] }, all).json).highlights).toEqual([])
    expect(JSON.parse(off.json)).not.toHaveProperty('highlights')
  })
})

describe('the note alone', () => {
  const alone = { ...source, transcript: false, note: '# Plan\n\nShip on Friday.', highlights: [] }

  test('is the title and the note as written, whatever the transcript options say', () => {
    for (const options of [all, { timestamps: false, speakers: false }]) {
      const files = exportContents(alone, options)
      expect(files.txt).toBe('Weekly sync\n\n# Plan\n\nShip on Friday.\n')
      expect(files.md).toBe('# Weekly sync\n\n# Plan\n\nShip on Friday.\n')
      expect(JSON.parse(files.json)).toEqual({ title: 'Weekly sync', language: 'en', note: '# Plan\n\nShip on Friday.' })
    }
  })

  test('an empty note is null in JSON', () => {
    expect(JSON.parse(exportContent('json', { ...alone, note: null }, all)).note).toBeNull()
  })
})
