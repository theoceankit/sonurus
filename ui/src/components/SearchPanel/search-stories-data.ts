// Made-up results for the stories of the search components.
import type { FilterSpeaker } from '../SpeakerFilterMenu/SpeakerFilterMenu'
import type { PanelHit, PanelRecording } from './SearchPanel'

export const SPEAKERS: FilterSpeaker[] = [
  { id: 'anna', name: 'Anna Petrova', handle: 'anna', color: 5 },
  { id: 'anders', name: 'Anders Lund', handle: 'anders', color: 2 },
  { id: 'lena', name: 'Lena Kovacs', handle: 'lena', color: 4 },
  { id: 'mark', name: 'Mark Ellis', handle: 'mark', color: 1 },
  { id: 'oliver', name: 'Oliver Grant', handle: 'oliver', color: 3 },
  { id: 'sofia', name: 'Sofia Ramos', handle: 'sofia.r', color: 2 },
]

const [anna, , lena, mark, oliver] = SPEAKERS

// The ranges of every "launch…" in a text, as the backend marks them.
function marked(text: string, word = 'launch'): [number, number][] {
  const ranges: [number, number][] = []
  const pattern = new RegExp(`\\b${word}\\w*`, 'gi')
  for (const match of text.matchAll(pattern)) ranges.push([match.index, match.index + match[0].length])
  return ranges
}

const hit = (key: string, kind: PanelHit['kind'], snippet: string, extra: Partial<PanelHit> = {}): PanelHit => ({
  key, kind, snippet, highlights: marked(snippet), ...extra,
})

export const RECORDINGS: PanelRecording[] = [
  {
    id: 1,
    key: '1',
    title: 'Weekly product sync',
    date: '4 Oct 2026',
    duration: '52:10',
    hitCount: 7,
    hits: [
      hit('1-0', 'title', 'Weekly product sync: launch review'),
      hit('1-1', 'segment', 'Okay, let\'s get started. The main topic today is the launch we shipped on Friday and what we learned from it.', { speaker: anna, time: '00:00' }),
      hit('1-2', 'segment', '… so if the launch slips again we have to tell support before the newsletter goes out, otherwise they hear it from customers first and nobody likes that …', { speaker: mark, time: '12:48' }),
    ],
  },
  {
    id: 2,
    key: '2',
    title: 'Interview: onboarding feedback',
    date: '2 Oct 2026',
    duration: '38:02',
    hitCount: 2,
    hits: [
      hit('2-0', 'segment', 'I didn\'t know the app could launch a recording by itself when a call starts.', { speaker: { kind: 'unknown', name: 'Unknown speaker 1' }, time: '07:31' }),
      hit('2-1', 'note', 'Ask about the launch checklist and who owns it', {}),
    ],
  },
  {
    id: 3,
    key: '3',
    title: 'Roadmap planning, Q4',
    date: '28 Sep 2026',
    duration: '1:14:40',
    hitCount: 1,
    hits: [
      hit('3-0', 'segment', 'Launch dates are set for the twelfth, nothing else moves.', { speaker: { kind: 'unassigned', name: 'Unassigned' }, time: '41:05' }),
    ],
  },
  {
    id: 4,
    key: '4',
    title: 'Customer call, Acme',
    date: '21 Sep 2026',
    duration: '24:18',
    hitCount: 3,
    hits: [
      hit('4-0', 'segment', 'When can we expect the launch of the export to spreadsheets?', { speaker: oliver, time: '03:12' }),
      hit('4-1', 'segment', 'We plan to launch it with the next release, end of the month.', { speaker: lena, time: '03:20' }),
      hit('4-2', 'note', 'Acme waits for the export launch; follow up in October', {}),
    ],
  },
]

// A long list: the same recordings again under other ids, for scrolling.
export const MANY_RECORDINGS: PanelRecording[] = Array.from({ length: 4 }, (_, round) => RECORDINGS.map(recording => ({
  ...recording,
  id: recording.id + round * 10,
  key: String(recording.id + round * 10),
  hits: recording.hits.map(item => ({ ...item, key: `${round}-${item.key}` })),
}))).flat()

// Without words: the recordings the filters keep, newest first, with no matches.
export const BARE_RECORDINGS: PanelRecording[] = RECORDINGS.map(recording => ({ ...recording, hitCount: 0, hits: [] }))

export const SUGGESTIONS = [anna, SPEAKERS[1]]
