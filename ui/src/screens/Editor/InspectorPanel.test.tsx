import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { ApiProvider } from '../../api/ApiProvider'
import { ApiError } from '../../api/client'
import { ALL_HANDS_ID } from '../../api/fixtures/all-hands'
import { DESIGN_REVIEW_ID, SPEAKER_IDS, WEEKLY_SYNC_ID, QUEUE_JOB, queueSnapshot } from '../../api/fixtures/data'
import { createFixtureClient, type FixtureClient, type FixtureOptions } from '../../api/fixtures/fixture-client'
import { dismissAllToasts } from '../../components/Toast/toast-store'
import { createKeyStore } from '../../media/active-segment'
import type { Playback, PlaybackState } from '../../media/playback'
import { OverlayProvider } from '../../OverlayProvider'
import { HOVER_DELAY } from '../../styles/motion'
import { InspectorPanel, type InspectorPanelProps } from './InspectorPanel'
import css from './InspectorPanel.module.css?raw'
import { SpeakerDialogs, type SpeakerRequest } from './SpeakerDialogs'
import { effectiveSpeaker, type RecordingEvent } from '../../api/types'

afterEach(dismissAllToasts)

// jsdom lays nothing out: the room for the rows is given by hand, and the panel
// hears of a change as from its ResizeObserver.
let resized: (() => void)[] = []
beforeEach(() => {
  resized = []
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resized.push(callback) }
    observe() {}
    unobserve() {}
    disconnect() {}
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

// Rows are 28 px, 2 px apart: 118 px hold four.
function room(height: number) {
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(height)
  act(() => resized.forEach(notify => notify()))
}
const shownRows = () => screen.getAllByRole('button', { name: /^Assign .+/ }).map(found => found.getAttribute('aria-label')!.replace('Assign ', ''))

const { unknown1, oliver } = SPEAKER_IDS
const possibleMatches: FixtureOptions = { board: 'possibleMatches' }

const standing: Playback = (() => {
  const state: PlaybackState = { currentTime: 0, duration: 53, paused: true, rate: 1, volume: 1, status: 'ready' }
  return { getState: () => state, subscribe: () => () => {}, load() {}, reload() {}, toggle() {}, seek() {}, setRate() {}, setVolume() {} }
})()

function Host({ id, panel }: { id: number | null; panel: Partial<InspectorPanelProps> }) {
  const [request, setRequest] = useState<SpeakerRequest | null>(null)
  return (
    <>
      <InspectorPanel transcriptId={id} playback={standing} onChooseSpeaker={setRequest} {...panel} />
      {request && <SpeakerDialogs request={request} onClose={() => setRequest(null)} />}
    </>
  )
}

function setup(id: number | null = DESIGN_REVIEW_ID, options: FixtureOptions = {}, panel: object = {}) {
  const client = createFixtureClient(options)
  const onClose = vi.fn()
  const view = render(
    <ApiProvider client={client}>
      <OverlayProvider>
        <Host id={id} panel={{ onClose, ...panel }} />
      </OverlayProvider>
    </ApiProvider>,
  )
  return { client, onClose, ...view }
}

const counter = (text: string) => screen.findByText(text)
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const card = () => screen.getByRole('region', { name: /^Who is/ })

describe('speakers', () => {
  test('talk time and the rows of the board', async () => {
    setup(WEEKLY_SYNC_ID)
    expect(await screen.findByText('Talk time')).toBeTruthy()
    expect(screen.getByText('0:53')).toBeTruthy()
    expect(screen.getByText('Anna Petrova')).toBeTruthy()
    expect(screen.getByText('0:19')).toBeTruthy()
  })

  test('as many rows as fit, the last place for Show N more, then all and Show less', async () => {
    room(118)
    setup(WEEKLY_SYNC_ID)
    const more = await screen.findByRole('button', { name: /Show 3 more/ })
    expect(screen.queryByText('Sofia Ramos')).toBeNull()
    await userEvent.click(more)
    expect(screen.getByRole('button', { name: 'Show less' })).toBeTruthy()
    expect(screen.getByText('Sofia Ramos')).toBeTruthy()
  })

  test('with no review too', async () => {
    room(118)
    setup(WEEKLY_SYNC_ID, { board: 'reviewDone' })
    expect(await screen.findByRole('button', { name: /Show 2 more/ })).toBeTruthy()
    expect(shownRows()).toEqual(['Mark Ellis', 'Anna Petrova', 'Oliver Grant'])
  })

  test('everyone fits: no Show more', async () => {
    room(178)
    setup(WEEKLY_SYNC_ID)
    expect(await screen.findByRole('button', { name: 'Assign Lena Kovacs' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Show \d more/ })).toBeNull()
  })

  test('rows follow the room', async () => {
    room(118)
    setup(WEEKLY_SYNC_ID)
    await screen.findByRole('button', { name: /Show 3 more/ })
    room(148)
    expect(screen.getByRole('button', { name: /Show 2 more/ })).toBeTruthy()
    room(58)
    expect(screen.getByRole('button', { name: /Show 5 more/ })).toBeTruthy()
    room(178)
    expect(screen.queryByRole('button', { name: /Show \d more/ })).toBeNull()
  })

  test('one speaker at least, however little room', async () => {
    room(20)
    setup(WEEKLY_SYNC_ID, { board: 'reviewDone' })
    expect(await screen.findByRole('button', { name: /Show 4 more/ })).toBeTruthy()
    expect(shownRows()).toEqual(['Mark Ellis'])
  })

  test('the speaker under review stays in sight, in the last place', async () => {
    room(58)
    setup()
    await counter('1 of 4')
    const current = within(card()).getByText(/^Unknown speaker/).textContent
    expect(screen.getAllByRole('button', { name: /^Assign .+/ }).map(found => found.getAttribute('aria-label'))).toEqual([`Assign ${current}`])
  })

  test('opened by hand, the list closes when the room changes, and not before', async () => {
    room(118)
    setup(WEEKLY_SYNC_ID)
    await userEvent.click(await screen.findByRole('button', { name: /Show 3 more/ }))
    room(119)
    expect(screen.getByRole('button', { name: 'Show less' })).toBeTruthy()
    room(148)
    expect(screen.getByRole('button', { name: /Show 2 more/ }).getAttribute('aria-expanded')).toBe('false')
  })

  test('eight speakers at most, however much room', async () => {
    room(2000)
    setup(ALL_HANDS_ID, { board: 'speakerCounts' })
    expect(await screen.findByRole('button', { name: /Show 7 more/ })).toBeTruthy()
    expect(shownRows()).toHaveLength(8)
  })

  test('before the room is known, everyone shows', async () => {
    setup(WEEKLY_SYNC_ID)
    expect(await screen.findByRole('button', { name: 'Assign Lena Kovacs' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Show \d more/ })).toBeNull()
  })

  test('review over: no dock', async () => {
    setup(WEEKLY_SYNC_ID, { board: 'reviewDone' })
    expect(await screen.findByText('Lena Kovacs')).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Review speakers' })).toBeNull()
  })

  test('unassigned: last, with only assign', async () => {
    setup(WEEKLY_SYNC_ID, { board: 'unassigned' })
    expect(await screen.findByRole('button', { name: 'Assign Unassigned' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Play Unassigned' })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Review speakers' })).toBeNull()
  })

  test('assign on a row opens Choose speaker and moves all its segments', async () => {
    const { client } = setup(WEEKLY_SYNC_ID, { board: 'unassigned' })
    await userEvent.click(await screen.findByRole('button', { name: 'Assign Unassigned' }))
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(within(dialog).getByRole('option', { name: /Kate Reyes/ }))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Assign' }))
    expect(await screen.findByText('Assigned to Kate Reyes')).toBeTruthy()
    const { segments } = await client.getTranscript(WEEKLY_SYNC_ID)
    expect(segments.filter(s => s.start === 16).map(s => s.unassigned)).toEqual([false])
  })
})

describe('panel states', () => {
  test('no recording: the tabs only', () => {
    setup(null)
    expect(screen.getByRole('tab', { name: 'Speakers' })).toBeTruthy()
    expect(screen.queryByText('Talk time')).toBeNull()
  })

  test('loading: the tabs only', () => {
    setup(WEEKLY_SYNC_ID, { scenario: 'loading' })
    expect(screen.getByRole('tab', { name: 'Speakers' })).toBeTruthy()
    expect(screen.queryByText('Talk time')).toBeNull()
  })

  test('failed: says so and retries', async () => {
    const listSpeakers = vi.fn(() => Promise.reject(new ApiError(500, 'Server error 500')))
    setup(WEEKLY_SYNC_ID, { overrides: { listSpeakers } })
    await userEvent.click(await screen.findByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(listSpeakers.mock.calls.length).toBeGreaterThan(1))
  })

  test('a recording with no segments says so', async () => {
    const client = createFixtureClient()
    const { segments } = await client.getTranscript(WEEKLY_SYNC_ID)
    for (const { start } of segments) await client.deleteSegment(WEEKLY_SYNC_ID, start)
    render(<ApiProvider client={client}><OverlayProvider><InspectorPanel transcriptId={WEEKLY_SYNC_ID} playback={standing} /></OverlayProvider></ApiProvider>)
    expect(await screen.findByText('No speakers')).toBeTruthy()
  })

  test('the close button closes the panel', async () => {
    const { onClose } = setup(WEEKLY_SYNC_ID)
    await screen.findByText('Talk time')
    await userEvent.click(button('Close inspector'))
    expect(onClose).toHaveBeenCalledOnce()
  })
})

describe('review', () => {
  test('opens on the first speaker with no name', async () => {
    setup()
    expect(await counter('1 of 4')).toBeTruthy()
    expect(within(card()).getByText('Unknown speaker 1')).toBeTruthy()
  })

  test('without possible matches only speakers with no name count', async () => {
    setup(WEEKLY_SYNC_ID)
    expect(await counter('1 of 1')).toBeTruthy()
  })

  test('possible matches wait for review too, in the order they first speak', async () => {
    setup(WEEKLY_SYNC_ID, possibleMatches)
    expect(await counter('1 of 4')).toBeTruthy()
  })

  test('a possible match is preselected and says so', async () => {
    setup(WEEKLY_SYNC_ID, possibleMatches, { initialSpeakerId: oliver })
    expect(await counter('3 of 4')).toBeTruthy()
    expect(within(card()).getByText('Possible match')).toBeTruthy()
    expect(within(card()).getByRole('button', { name: /^OG Oliver Grant/ }).getAttribute('aria-pressed')).toBe('true')
    expect(within(card()).getByText('Let me check the numbers and get back to you by Friday.')).toBeTruthy()
  })

  test('confirming a possible match keeps the segments, tells, and moves on for good', async () => {
    const { client } = setup(WEEKLY_SYNC_ID, possibleMatches, { initialSpeakerId: oliver })
    const assign = vi.spyOn(client, 'assignSpeaker')
    const before = (await client.getTranscript(WEEKLY_SYNC_ID)).segments.map(effectiveSpeaker)
    await counter('3 of 4')
    await userEvent.click(within(card()).getByRole('button', { name: 'Assign' }))
    expect(await screen.findByText('Confirmed as Oliver Grant')).toBeTruthy()
    expect(await counter('4 of 4')).toBeTruthy()
    expect(assign).not.toHaveBeenCalled()
    expect((await client.getTranscript(WEEKLY_SYNC_ID)).segments.map(effectiveSpeaker)).toEqual(before)
    // Kept by the backend: opened again, the recording does not ask about Oliver.
    expect(await client.getSpeakerCandidates(WEEKLY_SYNC_ID)).not.toHaveProperty(oliver)
  })

  test('Undo of a confirmation brings the possible match back', async () => {
    const { client } = setup(WEEKLY_SYNC_ID, possibleMatches, { initialSpeakerId: oliver })
    await counter('3 of 4')
    await userEvent.click(within(card()).getByRole('button', { name: 'Assign' }))
    await counter('4 of 4')
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    expect(await counter('3 of 4')).toBeTruthy()
    expect(card().getAttribute('aria-label')).toBe('Who is Oliver Grant?')
    expect((await client.getSpeakerCandidates(WEEKLY_SYNC_ID))[oliver].possible_match).toBe(true)
  })

  test('a failed confirmation says so and the speaker stays', async () => {
    setup(WEEKLY_SYNC_ID, { ...possibleMatches, overrides: { confirmPossibleMatch: () => Promise.reject(new ApiError(500, 'No')) } }, { initialSpeakerId: oliver })
    await counter('3 of 4')
    await userEvent.click(within(card()).getByRole('button', { name: 'Assign' }))
    expect(await screen.findByText('Failed to confirm the speaker: No')).toBeTruthy()
    expect(card().getAttribute('aria-label')).toBe('Who is Oliver Grant?')
  })

  test('another speaker for a possible match is an assignment', async () => {
    const { client } = setup(WEEKLY_SYNC_ID, possibleMatches, { initialSpeakerId: oliver })
    const confirm = vi.spyOn(client, 'confirmPossibleMatch')
    await counter('3 of 4')
    const starts = (await client.getTranscript(WEEKLY_SYNC_ID)).segments.filter(s => effectiveSpeaker(s) === oliver).map(s => s.start)
    await userEvent.click(within(card()).getByRole('button', { name: /Mark Ellis/ }))
    await userEvent.click(within(card()).getByRole('button', { name: 'Assign' }))
    expect(await screen.findByText('Assigned to Mark Ellis')).toBeTruthy()
    expect(confirm).not.toHaveBeenCalled()
    const { segments } = await client.getTranscript(WEEKLY_SYNC_ID)
    expect(segments.filter(s => starts.includes(s.start)).map(effectiveSpeaker)).toEqual(starts.map(() => SPEAKER_IDS.mark))
  })

  test('Assign waits for a choice, and a second click takes it back', async () => {
    setup()
    await counter('1 of 4')
    const assign = () => within(card()).getByRole('button', { name: 'Assign' }) as HTMLButtonElement
    expect(assign().disabled).toBe(true)
    const sofia = within(card()).getByRole('button', { name: /Sofia Ramos/ })
    await userEvent.click(sofia)
    expect(assign().disabled).toBe(false)
    await userEvent.click(sofia)
    expect(assign().disabled).toBe(true)
  })

  test('Assign moves all the segments, tells, and goes on', async () => {
    const { client } = setup()
    await counter('1 of 4')
    await userEvent.click(within(card()).getByRole('button', { name: /Sofia Ramos/ }))
    await userEvent.click(within(card()).getByRole('button', { name: 'Assign' }))
    expect(await screen.findByText('Assigned to Sofia Ramos')).toBeTruthy()
    expect(await counter('2 of 4')).toBeTruthy()
    const { segments } = await client.getTranscript(DESIGN_REVIEW_ID)
    expect(segments.filter(s => effectiveSpeaker(s) === SPEAKER_IDS.sofia).map(s => s.start)).toEqual([6, 57])
  })

  test('Undo gives the segments back and shows that speaker again', async () => {
    const { client } = setup()
    await counter('1 of 4')
    await userEvent.click(within(card()).getByRole('button', { name: /Sofia Ramos/ }))
    await userEvent.click(within(card()).getByRole('button', { name: 'Assign' }))
    await counter('2 of 4')
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    expect(await counter('1 of 4')).toBeTruthy()
    const { segments } = await client.getTranscript(DESIGN_REVIEW_ID)
    expect(segments.filter(s => effectiveSpeaker(s) === SPEAKER_IDS.unknown2).map(s => s.start)).toEqual([6, 57])
    expect(within(card()).getByRole('button', { name: /Sofia Ramos/ }).getAttribute('aria-pressed')).toBe('false')
    expect((within(card()).getByRole('button', { name: 'Assign' }) as HTMLButtonElement).disabled).toBe(true)
  })

  test('Undo after the last assignment brings the review back', async () => {
    setup(WEEKLY_SYNC_ID)
    await counter('1 of 1')
    await userEvent.click(within(card()).getByRole('button', { name: /Mark Ellis/ }))
    await userEvent.click(within(card()).getByRole('button', { name: 'Assign' }))
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Review speakers' })).toBeNull())
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    expect(await counter('1 of 1')).toBeTruthy()
  })

  test('Undo of an existing speaker names no one to remove', async () => {
    const { client } = setup(WEEKLY_SYNC_ID)
    const undo = vi.spyOn(client, 'undoSpeakerAssignment')
    await counter('1 of 1')
    await userEvent.click(within(card()).getByRole('button', { name: /Mark Ellis/ }))
    await userEvent.click(within(card()).getByRole('button', { name: 'Assign' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(undo).toHaveBeenCalledOnce())
    expect(undo.mock.calls[0][0]).toEqual({ transcriptId: WEEKLY_SYNC_ID, segmentStarts: [16], speakerId: unknown1, editedSegmentStarts: [] })
  })

  test('a failed undo says so', async () => {
    setup(WEEKLY_SYNC_ID, { overrides: { undoSpeakerAssignment: () => Promise.reject(new ApiError(501, 'No')) } })
    await counter('1 of 1')
    await userEvent.click(within(card()).getByRole('button', { name: /Mark Ellis/ }))
    await userEvent.click(within(card()).getByRole('button', { name: 'Assign' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    expect(await screen.findByText('Failed to undo: No')).toBeTruthy()
  })

  test('a failed assignment says so and stays', async () => {
    setup(WEEKLY_SYNC_ID, { overrides: { assignSpeaker: () => Promise.reject(new ApiError(500, 'No')) } })
    await counter('1 of 1')
    await userEvent.click(within(card()).getByRole('button', { name: /Mark Ellis/ }))
    await userEvent.click(within(card()).getByRole('button', { name: 'Assign' }))
    expect(await screen.findByText('Failed to assign the speaker: No')).toBeTruthy()
    expect(screen.getByText('1 of 1')).toBeTruthy()
  })

  test('Skip goes around', async () => {
    setup()
    await counter('1 of 4')
    for (const text of ['2 of 4', '3 of 4', '4 of 4', '1 of 4']) {
      await userEvent.click(within(card()).getByRole('button', { name: 'Skip' }))
      expect(await counter(text)).toBeTruthy()
    }
  })

  test('Close collapses, Resume opens on the next', async () => {
    setup()
    await counter('1 of 4')
    await userEvent.click(within(card()).getByRole('button', { name: 'Close review' }))
    expect(await screen.findByText('4 left')).toBeTruthy()
    // The card stays on its way out, as long as a panel moves.
    await waitFor(() => expect(screen.queryByRole('region', { name: /^Who is/ })).toBeNull())
    await userEvent.click(button('Resume'))
    expect(await counter('2 of 4')).toBeTruthy()
  })

  test('a click on a speaker with no name opens the card on them, also from collapsed', async () => {
    setup()
    await counter('1 of 4')
    await userEvent.click(within(card()).getByRole('button', { name: 'Close review' }))
    await userEvent.click(await screen.findByText('Unknown speaker 2'))
    expect(await counter('2 of 4')).toBeTruthy()
    expect(within(card()).getByText('Unknown speaker 2')).toBeTruthy()
  })

  test('a named speaker opens nothing', async () => {
    setup()
    await counter('1 of 4')
    await screen.findByText('Lena Kovacs')
    expect(screen.queryByRole('button', { name: /^LK Lena Kovacs/ })).toBeNull()
  })

  test('another recording starts over', async () => {
    const client = createFixtureClient()
    const tree = (id: number) => <ApiProvider client={client}><OverlayProvider><InspectorPanel transcriptId={id} playback={standing} /></OverlayProvider></ApiProvider>
    const { rerender } = render(tree(DESIGN_REVIEW_ID))
    await counter('1 of 4')
    await userEvent.click(within(card()).getByRole('button', { name: 'Skip' }))
    await counter('2 of 4')
    rerender(tree(WEEKLY_SYNC_ID))
    await counter('1 of 1')
    rerender(tree(DESIGN_REVIEW_ID))
    expect(await counter('1 of 4')).toBeTruthy()
  })

  test('the clip on the card has the levels of its own stretch', async () => {
    const getWaveform = vi.fn(async (_id: number, { bars }: { bars: number }) => Array<number>(bars).fill(0.75))
    setup(DESIGN_REVIEW_ID, { overrides: { getWaveform } })
    await counter('1 of 4')
    const clips = Object.values(await createFixtureClient().getSpeakerCandidates(DESIGN_REVIEW_ID))
      .flatMap(entry => (entry.clip ? [{ bars: 26, start: entry.clip.start, end: entry.clip.end }] : []))
    await waitFor(() => expect(getWaveform).toHaveBeenCalled())
    expect(clips).toContainEqual(getWaveform.mock.calls[0][1])
    const bar = () => within(card()).getByRole('button', { name: 'Play clip' }).nextElementSibling!.children[0] as HTMLElement
    await waitFor(() => expect(bar().style.height).toBe('75%'))
  })

  test('the edge cases of the card', async () => {
    setup()
    await counter('1 of 4')
    await userEvent.click(within(card()).getByRole('button', { name: 'Skip' }))
    await counter('2 of 4')
    expect(within(card()).getByText('0:29')).toBeTruthy()
    await userEvent.click(within(card()).getByRole('button', { name: 'Skip' }))
    await counter('3 of 4')
    expect(within(card()).queryByRole('button', { name: 'Play clip' })).toBeNull()
    expect(within(card()).getByRole('button', { name: /Kate Reyes/ })).toBeTruthy()
    await userEvent.click(within(card()).getByRole('button', { name: 'Skip' }))
    await counter('4 of 4')
    expect(within(card()).getByRole('button', { name: 'Play clip' })).toBeTruthy()
    expect(within(card()).getByRole('button', { name: 'More speakers' })).toBeTruthy()
    expect(within(card()).queryAllByRole('button', { pressed: false })).toEqual([])
  })
})

describe('speaker windows from the card', () => {
  test('More speakers: preselects, assigns and goes on', async () => {
    setup(WEEKLY_SYNC_ID)
    await counter('1 of 1')
    await userEvent.click(within(card()).getByRole('button', { name: 'More speakers' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('option', { name: /Mark Ellis/ }).getAttribute('aria-selected')).toBe('true')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Assign' }))
    expect(await screen.findByText(`Assigned to Mark Ellis`)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  test('More speakers takes what the card chose', async () => {
    setup(WEEKLY_SYNC_ID)
    await counter('1 of 1')
    await userEvent.click(within(card()).getByRole('button', { name: /Lena Kovacs/ }))
    await userEvent.click(within(card()).getByRole('button', { name: 'More speakers' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('option', { name: /Lena Kovacs/ }).getAttribute('aria-selected')).toBe('true')
  })

  test('closing Choose speaker leaves the card as it was', async () => {
    setup(WEEKLY_SYNC_ID)
    await counter('1 of 1')
    await userEvent.click(within(card()).getByRole('button', { name: 'More speakers' }))
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getByText('1 of 1')).toBeTruthy()
  })

  test('New speaker on the card opens the window at once, and Back returns to the card', async () => {
    setup()
    await counter('1 of 4')
    await userEvent.click(within(card()).getByRole('button', { name: /Priya Shah/ }))
    await userEvent.click(within(card()).getByRole('button', { name: 'New speaker' }))
    expect((await screen.findByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('')
    expect(screen.queryByRole('searchbox', { name: 'Search speakers' })).toBeNull()
    await userEvent.click(button('Back'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getByText('1 of 4')).toBeTruthy()
    expect(within(card()).getByRole('button', { name: /Priya Shah/ }).getAttribute('aria-pressed')).toBe('true')
  })

  test('New speaker on the card: Create and assign takes the whole voice and goes on, Undo brings it back', async () => {
    const { client } = setup()
    await counter('1 of 4')
    const { unknown2 } = SPEAKER_IDS
    const voice = (await client.getTranscript(DESIGN_REVIEW_ID)).segments.filter(s => effectiveSpeaker(s) === unknown2).map(s => s.start)
    await userEvent.click(within(card()).getByRole('button', { name: 'New speaker' }))
    await userEvent.type(await screen.findByRole('textbox', { name: 'Name' }), 'Olivia Brown')
    await userEvent.click(button('Create and assign'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(await screen.findByText('Assigned to Olivia Brown')).toBeTruthy()
    expect(await counter('2 of 4')).toBeTruthy()
    const olivia = (await client.listSpeakers()).find(s => s.name === 'Olivia Brown')!
    expect((await client.getTranscript(DESIGN_REVIEW_ID)).segments.filter(s => effectiveSpeaker(s) === olivia.id).map(s => s.start)).toEqual(voice)
    await userEvent.click(button('Undo'))
    expect(await counter('1 of 4')).toBeTruthy()
    expect((await client.listSpeakers()).some(s => s.name === 'Olivia Brown')).toBe(false)
  })

  test('a possible match can be given a new speaker too', async () => {
    const { client } = setup(WEEKLY_SYNC_ID, possibleMatches, { initialSpeakerId: oliver })
    await screen.findByText('Possible match')
    await userEvent.click(within(card()).getByRole('button', { name: 'New speaker' }))
    await userEvent.type(await screen.findByRole('textbox', { name: 'Name' }), 'Olivia Brown')
    await userEvent.click(button('Create and assign'))
    expect(await screen.findByText('Assigned to Olivia Brown')).toBeTruthy()
    expect((await client.getTranscript(WEEKLY_SYNC_ID)).segments.some(s => effectiveSpeaker(s) === oliver)).toBe(false)
  })

  test('New speaker from More speakers: Back returns to Choose speaker', async () => {
    setup(WEEKLY_SYNC_ID)
    await counter('1 of 1')
    await userEvent.click(within(card()).getByRole('button', { name: 'More speakers' }))
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'New speaker' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Back' }))
    expect(await screen.findByRole('searchbox', { name: 'Search speakers' })).toBeTruthy()
  })

  test('from Choose speaker: the name comes along, Back returns with the search', async () => {
    setup(WEEKLY_SYNC_ID)
    await counter('1 of 1')
    await userEvent.click(within(card()).getByRole('button', { name: 'More speakers' }))
    await userEvent.type(await screen.findByRole('searchbox', { name: 'Search speakers' }), 'Zoe')
    await userEvent.click(screen.getByRole('button', { name: 'Add "Zoe" as a new speaker' }))
    expect((await screen.findByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('Zoe')
    await userEvent.click(button('Back'))
    expect((await screen.findByRole('searchbox', { name: 'Search speakers' }) as HTMLInputElement).value).toBe('Zoe')
  })

  test('Create and assign, then Undo: the voice is back and the new speaker is gone', async () => {
    const { client } = setup(WEEKLY_SYNC_ID)
    await counter('1 of 1')
    await userEvent.click(within(card()).getByRole('button', { name: 'More speakers' }))
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'New speaker' }))
    await userEvent.type(await screen.findByRole('textbox', { name: 'Name' }), 'Olivia Brown')
    await userEvent.click(button('Create and assign'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(await screen.findByText('Assigned to Olivia Brown')).toBeTruthy()
    await userEvent.click(button('Undo'))
    expect(await counter('1 of 1')).toBeTruthy()
    expect((await client.listSpeakers()).some(s => s.name === 'Olivia Brown')).toBe(false)
    expect((await client.getTranscript(WEEKLY_SYNC_ID)).segments.some(s => effectiveSpeaker(s) === unknown1)).toBe(true)
  })

  test('New speaker shows the handle the name brings, numbered when taken, and one typed goes with it', async () => {
    const { client } = setup(WEEKLY_SYNC_ID)
    await counter('1 of 1')
    await userEvent.click(within(card()).getByRole('button', { name: 'More speakers' }))
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'New speaker' }))
    await userEvent.type(await screen.findByRole('textbox', { name: 'Name' }), 'Mark Ellis')
    const handle = screen.getByRole('textbox', { name: 'Handle' }) as HTMLInputElement
    await waitFor(() => expect(handle.value).toBe('mark.ellis2'))
    await userEvent.clear(handle)
    await userEvent.type(handle, 'mark.ellis')
    expect(screen.getByText('@mark.ellis is taken by Mark Ellis.')).toBeTruthy()
    expect((button('Create and assign') as HTMLButtonElement).disabled).toBe(true)
    await userEvent.clear(handle)
    await userEvent.type(handle, 'markie')
    await userEvent.click(button('Create and assign'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect((await client.listSpeakers()).find(s => s.handle === 'markie')).toMatchObject({ name: 'Mark Ellis', handle_manual: true })
  })

  // Choose a picture in New speaker and Save its crop: jsdom draws nothing, so the
  // picture's size and the canvas are given by hand.
  async function chooseNewSpeakerPhoto() {
    URL.createObjectURL = vi.fn(() => 'blob:picture')
    URL.revokeObjectURL = vi.fn()
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D)
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(done => done(new Blob(['photo'], { type: 'image/jpeg' })))
    await userEvent.click(screen.getByRole('button', { name: 'Change avatar' }))
    await screen.findByRole('dialog', { name: 'Avatar' })
    fireEvent.change(screen.getByLabelText('Photo file'), { target: { files: [new File(['x'], 'me.jpg', { type: 'image/jpeg' })] } })
    const crop = await screen.findByRole('dialog', { name: 'Avatar' })
    await screen.findByRole('group', { name: 'Photo position' })
    const picture = crop.querySelector('img')!
    Object.defineProperty(picture, 'naturalWidth', { value: 300 })
    Object.defineProperty(picture, 'naturalHeight', { value: 300 })
    fireEvent.load(picture)
    await userEvent.click(within(crop).getByRole('button', { name: 'Save photo' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Done' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Avatar' })).toBeNull())
  }

  test('a photo chosen in New speaker goes to the speaker once they exist', async () => {
    const { client } = setup(WEEKLY_SYNC_ID)
    await counter('1 of 1')
    await userEvent.click(within(card()).getByRole('button', { name: 'More speakers' }))
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'New speaker' }))
    await userEvent.type(await screen.findByRole('textbox', { name: 'Name' }), 'Olivia Brown')
    await chooseNewSpeakerPhoto()
    await userEvent.click(button('Create and assign'))
    await waitFor(async () => expect((await client.listSpeakers()).find(s => s.name === 'Olivia Brown')?.photo_url).toMatch(/^data:image\/jpeg/))
  })

  test('a photo that is not saved leaves the new speaker, and says so', async () => {
    const { client } = setup(WEEKLY_SYNC_ID, { overrides: { setSpeakerPhoto: () => Promise.reject(new ApiError(413, 'The photo is larger than 2 MB')) } })
    await counter('1 of 1')
    await userEvent.click(within(card()).getByRole('button', { name: 'More speakers' }))
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'New speaker' }))
    await userEvent.type(await screen.findByRole('textbox', { name: 'Name' }), 'Olivia Brown')
    await chooseNewSpeakerPhoto()
    await userEvent.click(button('Create and assign'))
    expect(await screen.findByText('The photo was not saved: The photo is larger than 2 MB')).toBeTruthy()
    expect((await client.listSpeakers()).find(s => s.name === 'Olivia Brown')?.photo).toBeFalsy()
  })

  test('a failure while creating shows in the window', async () => {
    setup(WEEKLY_SYNC_ID, { overrides: { assignSpeaker: () => Promise.reject(new ApiError(500, 'Server error 500')) } })
    await counter('1 of 1')
    await userEvent.click(within(card()).getByRole('button', { name: 'More speakers' }))
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'New speaker' }))
    await userEvent.type(await screen.findByRole('textbox', { name: 'Name' }), 'Olivia')
    await userEvent.click(button('Create and assign'))
    expect(await within(screen.getByRole('dialog')).findByText('Server error 500')).toBeTruthy()
  })
})

// The rows stand 2 px apart: a pointer going from one speaker to the next must not
// fall between them, or the highlight goes out and comes back on the way.
test('a row takes the pointer over the gap under it', () => {
  expect(css).toMatch(/\.row \{[^}]*padding-block-end: var\(--space-half\)/)
  expect(css).toMatch(/\.row > \*::after \{[^}]*inset: 100% 0 calc\(var\(--space-half\) \* -1\)/)
})

describe('highlighting a speaker', () => {
  const lit = () => [...document.querySelectorAll('[data-highlighted]')]
  const rowOf = (name: string) => screen.getByRole('button', { name: `Assign ${name}` }).closest('[class~="speakerRow"]')!
  const rows = () => [...document.querySelectorAll('[class~="speakerRow"]')]
  const pieces = () => [...document.querySelectorAll<HTMLElement>('[data-segment]')]
  // The pointer has to stay on a speaker for the delay; the clock also runs on its own,
  // so that loading still settles.
  const rest = () => act(() => { vi.advanceTimersByTime(HOVER_DELAY) })
  beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }) })
  afterEach(() => { vi.useRealTimers() })

  function highlighted(id: number | null = WEEKLY_SYNC_ID, options: FixtureOptions = {}) {
    const highlight = createKeyStore<string | null>(null)
    return { highlight, ...setup(id, options, { highlight }) }
  }

  test('the pointer over a row highlights that speaker until it leaves', async () => {
    const { highlight } = highlighted()
    await userEvent.hover(await screen.findByRole('button', { name: 'Assign Mark Ellis' }).then(found => found.closest('[class~="speakerRow"]')!))
    rest()
    expect(highlight.get()).toBe(SPEAKER_IDS.mark)
    await userEvent.unhover(rowOf('Mark Ellis'))
    expect(highlight.get()).toBeNull()
  })

  test('a pointer passing over the rows and talk time highlights nothing', async () => {
    const { highlight } = highlighted(WEEKLY_SYNC_ID, { board: 'reviewDone' })
    await screen.findByText('Talk time')
    for (const target of [pieces()[1], rowOf('Anna Petrova'), rowOf('Mark Ellis')]) {
      await userEvent.hover(target)
      await userEvent.unhover(target)
    }
    rest()
    expect(highlight.get()).toBeNull()
    expect(lit()).toEqual([])
  })

  test('once a speaker is lit, the next row and the next piece of talk time light up at once', async () => {
    const { highlight } = highlighted(WEEKLY_SYNC_ID, { board: 'reviewDone' })
    await screen.findByText('Talk time')
    await userEvent.hover(rowOf('Anna Petrova'))
    rest()
    await userEvent.hover(rowOf('Mark Ellis'))
    expect(highlight.get()).toBe(SPEAKER_IDS.mark)
    await userEvent.hover(pieces()[0])
    await userEvent.hover(pieces()[1])
    expect(lit()).toEqual([rows()[1]])
  })

  test('the pointer over talk time highlights the speaker and lights up their row', async () => {
    const { highlight } = highlighted(WEEKLY_SYNC_ID, { board: 'reviewDone' })
    await screen.findByText('Talk time')
    await userEvent.hover(pieces()[1])
    rest()
    expect(highlight.get()).not.toBeNull()
    expect(lit()).toEqual([rows()[1]])
    expect(pieces()[0].style.background).toContain('-bg)')
    expect(pieces()[1].style.background).toContain('-mid)')
  })

  test('a speaker under Show N more lights up Show N more, which stays closed', async () => {
    room(118)
    const { highlight } = highlighted()
    const more = await screen.findByRole('button', { name: /Show 3 more/ })
    await userEvent.hover(pieces().at(-1)!)
    rest()
    expect(highlight.get()).toBe(SPEAKER_IDS.lena)
    expect(lit()).toContain(more.parentElement)
    expect(more.getAttribute('aria-expanded')).toBe('false')
  })

  test('a row highlights its speaker while the focus is in it', async () => {
    const { highlight } = highlighted(WEEKLY_SYNC_ID, { board: 'reviewDone' })
    await screen.findByText('Talk time')
    act(() => screen.getByRole('button', { name: 'Assign Anna Petrova' }).focus())
    expect(highlight.get()).toBe(SPEAKER_IDS.anna)
    await userEvent.tab()
    const next = (document.activeElement as HTMLElement).getAttribute('aria-label')!.replace('Assign ', '')
    expect(highlight.get()).not.toBe(SPEAKER_IDS.anna)
    expect(lit()).toEqual([rowOf(next)])
    act(() => (document.activeElement as HTMLElement).blur())
    expect(highlight.get()).toBeNull()
  })

  test('works the same with the review card open or collapsed', async () => {
    const { highlight } = highlighted()
    await userEvent.hover(await screen.findByRole('button', { name: 'Assign Anna Petrova' }).then(found => found.closest('[class~="speakerRow"]')!))
    rest()
    expect(highlight.get()).toBe(SPEAKER_IDS.anna)
    await userEvent.click(within(card()).getByRole('button', { name: 'Close review' }))
    await userEvent.hover(rowOf('Mark Ellis'))
    rest()
    expect(highlight.get()).toBe(SPEAKER_IDS.mark)
  })

  test('Show less under the pointer takes the highlight away', async () => {
    room(118)
    const { highlight } = highlighted()
    await userEvent.click(await screen.findByRole('button', { name: /Show 3 more/ }))
    await userEvent.hover(rowOf('Sofia Ramos'))
    rest()
    expect(highlight.get()).toBe(SPEAKER_IDS.sofia)
    await userEvent.click(screen.getByRole('button', { name: 'Show less' }))
    expect(highlight.get()).toBeNull()
  })

  test('closing the panel, another recording and an assigned voice take the highlight away', async () => {
    const highlight = createKeyStore<string | null>(null)
    const client = createFixtureClient()
    const view = (id: number, open: boolean) => (
      <ApiProvider client={client}><OverlayProvider><Host id={id} panel={{ highlight, open }} /></OverlayProvider></ApiProvider>
    )
    const { rerender } = render(view(WEEKLY_SYNC_ID, true))
    await userEvent.hover(await screen.findByRole('button', { name: 'Assign Mark Ellis' }).then(found => found.closest('[class~="speakerRow"]')!))
    rest()
    rerender(view(WEEKLY_SYNC_ID, false))
    expect(highlight.get()).toBeNull()

    rerender(view(WEEKLY_SYNC_ID, true))
    await userEvent.hover(rowOf('Mark Ellis'))
    rest()
    rerender(view(DESIGN_REVIEW_ID, true))
    await screen.findByText('Lena Kovacs')
    expect(highlight.get()).toBeNull()

    await userEvent.hover(rowOf('Unknown speaker 1'))
    rest()
    expect(highlight.get()).not.toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Assign Unknown speaker 1' }))
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(within(dialog).getByRole('option', { name: /Oliver Grant/ }))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Assign' }))
    await screen.findByText('Assigned to Oliver Grant')
    expect(highlight.get()).toBeNull()
  })
})

test('a recording without speakers says so, and asks for no candidates', async () => {
  const base = createFixtureClient()
  const getSpeakerCandidates = vi.fn(base.getSpeakerCandidates)
  setup(WEEKLY_SYNC_ID, {
    overrides: {
      getTranscript: async id => ({ ...await base.getTranscript(id), diarized: false }),
      getSpeakerCandidates,
    },
  })
  expect(await screen.findByText('Speakers were not identified')).toBeTruthy()
  expect(screen.queryByText('Talk time')).toBeNull()
  expect(screen.queryByRole('region', { name: /^Who is/ })).toBeNull()
})

test('a recording without speakers offers to identify them', async () => {
  const base = createFixtureClient()
  const identifySpeakers = vi.fn(async (id: number) => ({ ...await base.transcribeAgain(id, { whisperModel: null, language: null }), kind: 'identify_speakers' as const }))
  setup(WEEKLY_SYNC_ID, {
    overrides: { getTranscript: async id => ({ ...await base.getTranscript(id), diarized: false }), identifySpeakers },
  })
  await userEvent.click(await screen.findByRole('button', { name: 'Identify speakers' }))
  expect(identifySpeakers).toHaveBeenCalledWith(WEEKLY_SYNC_ID)
})

test('without the diarization model (a broken installation) it says to reinstall, with nothing to download', async () => {
  setup(WEEKLY_SYNC_ID, {
    installedModels: ['large-v3'],
    brokenInstall: true,
    overrides: { getTranscript: async id => ({ ...await createFixtureClient().getTranscript(id), diarized: false }) },
  })
  expect(await screen.findByText('The diarization model is missing. Reinstall Sonorus.')).toBeTruthy()
  expect((await screen.findByRole('button', { name: 'Identify speakers' })).hasAttribute('disabled')).toBe(true)
  expect(screen.queryByRole('button', { name: 'Download in Settings' })).toBeNull()
})

test('a recording in the queue keeps its speakers as they are', async () => {
  const job = { ...QUEUE_JOB, kind: 'transcribe_again' as const, transcript_id: DESIGN_REVIEW_ID }
  setup(DESIGN_REVIEW_ID, { overrides: { getQueue: async () => queueSnapshot({ jobs: [job] }) } })
  expect(await screen.findByText('Speakers can be changed once the recording leaves the queue')).toBeTruthy()
  expect(screen.queryByText('Talk time')).toBeNull()
})

test('a recording whose job failed keeps its speakers editable', async () => {
  const job = { ...QUEUE_JOB, kind: 'transcribe_again' as const, transcript_id: DESIGN_REVIEW_ID, status: 'failed' as const }
  setup(DESIGN_REVIEW_ID, { overrides: { getQueue: async () => queueSnapshot({ jobs: [job] }) } })
  expect(await screen.findByText('Talk time')).toBeTruthy()
  expect(screen.queryByText('Speakers can be changed once the recording leaves the queue')).toBeNull()
})

describe('invitees of the event of the recording', () => {
  const { mark, lena } = SPEAKER_IDS
  const EVENT: RecordingEvent = {
    calendar_id: 'work', calendar_name: 'Work', uid: 'sync', title: 'Weekly product sync',
    start: '2026-10-04T02:00:00Z', end: '2026-10-04T03:00:00Z',
    organizer: { name: 'Lena Kovacs', email: 'Lena.Kovacs@example.com' },
    attendees: [
      { name: 'Mark Ellis', email: 'mark@example.com' },
      { name: 'Zoe Hart', email: 'zoe@example.com' },
      { name: null, email: 'ghost@example.com' },
    ],
  }
  const withEvent: FixtureOptions = { recordingEvents: { [WEEKLY_SYNC_ID]: EVENT } }
  const invited = async () => {
    await counter('1 of 1')
    await userEvent.click(within(card()).getByRole('button', { name: 'More speakers' }))
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(within(dialog).getByRole('button', { name: /Invited to this meeting/ }))
    return dialog
  }
  const emailsOf = async (client: FixtureClient, id: string) => (await client.listSpeakers()).find(s => s.id === id)?.emails

  test('the card marks the invited candidates, in the order of their voices', async () => {
    setup(WEEKLY_SYNC_ID, withEvent)
    await counter('1 of 1')
    const names = within(card()).getAllByRole('button', { pressed: false }).map(found => found.textContent)
    expect(names[0]).toMatch(/^ME?Mark EllisMaybe invited/)
    expect(within(within(card()).getByRole('button', { name: /Lena Kovacs/ })).getByText('Invited')).toBeTruthy()
  })

  test('without an event no one is marked', async () => {
    setup(WEEKLY_SYNC_ID)
    await counter('1 of 1')
    expect(within(card()).queryByText(/invited/i)).toBeNull()
  })

  test('an invitee who is no speaker yet becomes one, with their email', async () => {
    const { client } = setup(WEEKLY_SYNC_ID, withEvent)
    const dialog = await invited()
    await userEvent.dblClick(within(dialog).getByRole('option', { name: /Zoe Hart/ }))
    expect(await screen.findByText('Assigned to Zoe Hart')).toBeTruthy()
    const zoe = (await client.listSpeakers()).find(s => s.name === 'Zoe Hart')
    expect(zoe?.emails).toEqual(['zoe@example.com'])
  })

  test('a speaker known by the name gets the email, and Undo takes it back', async () => {
    const { client } = setup(WEEKLY_SYNC_ID, withEvent)
    const dialog = await invited()
    await userEvent.dblClick(within(dialog).getByRole('option', { name: /Mark Ellis/ }))
    expect(await screen.findByText('Assigned to Mark Ellis')).toBeTruthy()
    expect(await emailsOf(client, mark)).toEqual(['mark@example.com'])
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(async () => expect(await emailsOf(client, mark)).toEqual([]))
  })

  test('a speaker known by the email keeps what they have', async () => {
    const { client } = setup(WEEKLY_SYNC_ID, withEvent)
    const assign = vi.spyOn(client, 'assignSpeaker')
    const dialog = await invited()
    await userEvent.dblClick(within(dialog).getByRole('option', { name: /Lena Kovacs/ }))
    await screen.findByText('Assigned to Lena Kovacs')
    expect(assign.mock.calls[0][0].target).toEqual({ id: lena })
    expect(await emailsOf(client, lena)).toEqual(['lena.kovacs@example.com'])
  })

  test('an invitee with only an email opens New speaker, and the speaker made gets the email', async () => {
    const { client } = setup(WEEKLY_SYNC_ID, withEvent)
    const dialog = await invited()
    await userEvent.dblClick(within(dialog).getByRole('option', { name: /ghost@example\.com/ }))
    const create = await screen.findByRole('dialog', { name: 'New speaker' })
    const name = within(create).getByRole('textbox', { name: 'Name' }) as HTMLInputElement
    expect(name.value).toBe('')
    await userEvent.type(name, 'Casper{Enter}')
    expect(await screen.findByText('Assigned to Casper')).toBeTruthy()
    expect((await client.listSpeakers()).find(s => s.name === 'Casper')?.emails).toEqual(['ghost@example.com'])
  })
})

// The control that had the focus leaves with the card: the focus goes on in the panel.
describe('focus after a voice leaves the review', () => {
  const focused = () => document.activeElement as HTMLElement

  test('the last assignment puts it on the row of the speaker the voice went to', async () => {
    setup(WEEKLY_SYNC_ID)
    await counter('1 of 1')
    await userEvent.click(within(card()).getByRole('button', { name: /Mark Ellis/ }))
    await userEvent.click(within(card()).getByRole('button', { name: 'Assign' }))
    await waitFor(() => expect(focused().getAttribute('aria-label')).toBe('Assign Mark Ellis'))
  })

  test('so does the last one from More speakers', async () => {
    setup(WEEKLY_SYNC_ID)
    await counter('1 of 1')
    await userEvent.click(within(card()).getByRole('button', { name: 'More speakers' }))
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Assign' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(focused().getAttribute('aria-label')).toBe('Assign Mark Ellis'))
  })

  test('and the last one to a new speaker, on their row', async () => {
    setup(WEEKLY_SYNC_ID)
    await counter('1 of 1')
    await userEvent.click(within(card()).getByRole('button', { name: 'New speaker' }))
    await userEvent.type(await screen.findByRole('textbox', { name: 'Name' }), 'Olivia Brown')
    await userEvent.click(button('Create and assign'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(focused().getAttribute('aria-label')).toBe('Assign Olivia Brown'))
  })

  test('a speaker behind Show N more: on Show N more', async () => {
    room(58)
    setup(WEEKLY_SYNC_ID)
    await counter('1 of 1')
    await userEvent.click(within(card()).getByRole('button', { name: /Lena Kovacs/ }))
    await userEvent.click(within(card()).getByRole('button', { name: 'Assign' }))
    await waitFor(() => expect(focused().textContent).toMatch(/^Show \d more/))
  })

  test('a confirmed possible match moves it on too', async () => {
    setup(WEEKLY_SYNC_ID, possibleMatches, { initialSpeakerId: oliver })
    await counter('3 of 4')
    await userEvent.click(within(card()).getByRole('button', { name: 'Assign' }))
    await counter('4 of 4')
    await waitFor(() => expect(focused()).toBe(card().querySelector('[aria-pressed]')))
  })

  test('with more to review, on the first choice of the next card', async () => {
    setup()
    await counter('1 of 4')
    await userEvent.click(within(card()).getByRole('button', { name: /Sofia Ramos/ }))
    await userEvent.click(within(card()).getByRole('button', { name: 'Assign' }))
    await counter('2 of 4')
    await waitFor(() => expect(focused()).toBe(card().querySelector('[aria-pressed]')))
  })

  test('and from a window over the card', async () => {
    setup()
    await counter('1 of 4')
    await userEvent.click(within(card()).getByRole('button', { name: 'More speakers' }))
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Assign' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await counter('2 of 4')
    await waitFor(() => expect(focused()).toBe(card().querySelector('[aria-pressed]')))
  })
})
