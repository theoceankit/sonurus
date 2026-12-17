import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Profiler, useEffect, useState, type ReactNode } from 'react'
import { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { ApiProvider } from '../../api/ApiProvider'
import { ApiError } from '../../api/client'
import { useKeepNote, useQueueEventsSync, useSetSpeakerPhoto } from '../../api/queries'
import { DESIGN_REVIEW_ID, QUEUE_JOB, queueSnapshot, SPEAKER_IDS, WEEKLY_SYNC_ID } from '../../api/fixtures/data'
import { effectiveSpeaker } from '../../api/types'
import { createFixtureClient, type FixtureOptions } from '../../api/fixtures/fixture-client'
import { longSegments } from '../../api/fixtures/long-recording'
import { dismissAllToasts } from '../../components/Toast/toast-store'
import { createKeyStore, type KeyStore } from '../../media/active-segment'
import type { Playback, PlaybackState } from '../../media/playback'
import { OverlayProvider } from '../../OverlayProvider'
import type { ElectronSettings, ExportRequest, ExportResult } from '../../platform/electron-api'
import { createMockElectronAPI } from '../../platform/electron-api-mock'
import { DEFAULT_SETTINGS } from '../../platform/settings'
import { TranscriptPanel } from './TranscriptPanel'

const paragraphRenders = vi.hoisted(() => ({ count: 0 }))

vi.mock('../../components/Paragraph/Paragraph', async original => {
  const module = await original<typeof import('../../components/Paragraph/Paragraph')>()
  return {
    ...module,
    Paragraph: (props: Parameters<typeof module.Paragraph>[0]) => {
      paragraphRenders.count++
      return module.Paragraph(props)
    },
  }
})

function fakePlayback(initial: Partial<PlaybackState> = {}) {
  let state: PlaybackState = { currentTime: 0, duration: 53, paused: true, rate: 1, volume: 1, status: 'ready', ...initial }
  const listeners = new Set<() => void>()
  const change = (next: Partial<PlaybackState>) => {
    state = { ...state, ...next }
    listeners.forEach(listener => listener())
  }
  const playback = {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    load: vi.fn(),
    reload: vi.fn(),
    toggle: vi.fn(() => change({ paused: !state.paused })),
    seek: vi.fn((seconds: number) => change({ currentTime: seconds })),
    setRate: vi.fn(),
    setVolume: vi.fn(),
  } satisfies Playback
  return { playback, change }
}

const setup = (
  options: FixtureOptions = {},
  id: number | null = WEEKLY_SYNC_ID,
  wrap: (panel: ReactNode) => ReactNode = panel => panel,
  highlight: KeyStore<string | null> = createKeyStore<string | null>(null),
) => {
  const client = createFixtureClient(options)
  const { playback, change } = fakePlayback()
  const onShowAllSpeakers = vi.fn()
  render(
    <ApiProvider client={client}>
      <OverlayProvider>{wrap(<TranscriptPanel transcriptId={id} playback={playback} highlight={highlight} onShowAllSpeakers={onShowAllSpeakers} />)}</OverlayProvider>
    </ApiProvider>,
  )
  return { client, playback, change, onShowAllSpeakers, highlight }
}

const text = (value: string) => screen.findByText(value)
const FIRST = "Okay, let's get started. The main topic today is the release we shipped on Friday."
const MARK_FIRST = 'Right. The queue work landed, and so far nobody has reported a crash.'
const MARK_SECOND = 'Retry for failed jobs works too, I checked it.'

// Closing a menu gives the focus back a moment later: that must not land in the next test.
beforeEach(() => new Promise(resolve => setTimeout(resolve)))
afterEach(() => {
  dismissAllToasts()
  vi.unstubAllGlobals()
})

function GiveAnnaPhoto() {
  const setPhoto = useSetSpeakerPhoto()
  return <button onClick={() => setPhoto.mutate({ speakerId: SPEAKER_IDS.anna, photo: new Blob(['x'], { type: 'image/jpeg' }) })}>Give Anna a photo</button>
}

test('a photo set while the transcript is open shows in its turns', async () => {
  setup({}, WEEKLY_SYNC_ID, panel => <>{panel}<GiveAnnaPhoto /></>)
  await text(FIRST)
  const anna = () => document.querySelector(`[data-speaker="${SPEAKER_IDS.anna}"]`)!
  expect(anna().querySelector('img')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Give Anna a photo' }))
  await waitFor(() => expect(anna().querySelector('img')?.getAttribute('src')).toMatch(/^data:image\/jpeg/))
})

describe('states', () => {
  test('no recording: an empty panel', () => {
    setup({}, null)
    expect(screen.queryByRole('heading')).toBeNull()
  })

  test('loading: an empty panel', () => {
    setup({ scenario: 'loading' })
    expect(screen.queryByRole('heading')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
  })

  test('failed: a message and Retry that asks again', async () => {
    const client = createFixtureClient()
    const get = vi.spyOn(client, 'getTranscript').mockRejectedValueOnce(new ApiError(500, 'No'))
    const { playback } = fakePlayback()
    render(<ApiProvider client={client}><OverlayProvider><TranscriptPanel transcriptId={WEEKLY_SYNC_ID} playback={playback} /></OverlayProvider></ApiProvider>)
    await text('Could not load this recording')
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await text(FIRST)
    expect(get).toHaveBeenCalledTimes(2)
  })

  test('no segments: says so under the header', async () => {
    const client = createFixtureClient()
    const transcript = await client.getTranscript(WEEKLY_SYNC_ID)
    vi.spyOn(client, 'getTranscript').mockResolvedValue({ ...transcript, segments: [] })
    const { playback } = fakePlayback()
    render(<ApiProvider client={client}><OverlayProvider><TranscriptPanel transcriptId={WEEKLY_SYNC_ID} playback={playback} /></OverlayProvider></ApiProvider>)
    await text('No speech in this recording')
    expect(screen.getByRole('heading', { name: 'Weekly product sync' })).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Copy transcript' }) as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('content', () => {
  test('header as on the boards: the date comes from the list', async () => {
    setup()
    await screen.findByRole('heading', { name: 'Weekly product sync' })
    await text('4 Oct 2026, 02:33')
    expect(screen.getByText('English')).toBeTruthy()
  })

  test('neighbouring segments of one speaker are one turn', async () => {
    setup()
    await text(FIRST)
    expect(screen.getAllByRole('button', { name: 'Mark Ellis' })).toHaveLength(2)
    const first = screen.getAllByRole('button', { name: 'Mark Ellis' })[0].closest('[class*="turn"]')!.parentElement!
    expect(within(first).getByText(MARK_FIRST)).toBeTruthy()
    expect(within(first).getByText(MARK_SECOND)).toBeTruthy()
  })

  test('an unknown speaker is numbered, and is an ordinary turn', async () => {
    setup()
    await screen.findByRole('button', { name: 'Unknown speaker 1' })
    await userEvent.click(screen.getByRole('button', { name: 'Unknown speaker 1' }))
    expect(screen.getByRole('dialog', { name: 'Change speaker' })).toBeTruthy()
  })

  test('Unassigned segments show as such and open the menu too', async () => {
    setup({ board: 'unassigned' })
    await userEvent.click(await screen.findByRole('button', { name: 'Unassigned' }))
    expect(screen.getByRole('dialog', { name: 'Change speaker' })).toBeTruthy()
  })
})

describe('playing', () => {
  test('nothing marked until the audio has moved', async () => {
    setup()
    await text(FIRST)
    expect(screen.queryByTestId('playing')).toBeNull()
  })

  test('marks the paragraph of the time, moves on, and none in a pause', async () => {
    const { change } = setup()
    await text(MARK_SECOND)
    act(() => change({ currentTime: 9 }))
    expect(screen.getByTestId('playing').parentElement!.textContent).toContain(MARK_SECOND)
    act(() => change({ currentTime: 26 }))
    expect(screen.queryByTestId('playing')).toBeNull()
  })

  test('a click on the time of a turn seeks without playing', async () => {
    const { playback } = setup()
    await userEvent.click(await screen.findByRole('button', { name: 'Go to 00:05' }))
    expect(playback.seek).toHaveBeenCalledExactlyOnceWith(5)
    expect(playback.toggle).not.toHaveBeenCalled()
  })

  test('Play on a paragraph seeks and plays', async () => {
    const { playback } = setup()
    await userEvent.hover(await text(MARK_SECOND))
    await userEvent.click(screen.getByRole('button', { name: 'Play' }))
    expect(playback.seek).toHaveBeenCalledExactlyOnceWith(8)
    expect(playback.toggle).toHaveBeenCalledOnce()
  })

  test('Play on a paragraph while playing only seeks', async () => {
    const { playback, change } = setup()
    act(() => change({ paused: false }))
    await userEvent.hover(await text(MARK_SECOND))
    await userEvent.click(screen.getByRole('button', { name: 'Play' }))
    expect(playback.toggle).not.toHaveBeenCalled()
  })
})

describe('a long recording', () => {
  const longOptions: FixtureOptions = { board: 'longRecording' }
  const LONG_ID = 1000

  test('has about 3000 segments over 3 hours, the same on every run', () => {
    const segments = longSegments()
    expect(segments.length).toBeGreaterThan(3000)
    expect(segments.at(-1)!.end).toBeGreaterThan(3 * 60 * 60)
    expect(longSegments()[100]).toEqual(segments[100])
  })

  test('a tick inside a segment commits nothing, a change renders two paragraphs', async () => {
    const onCommit = vi.fn()
    const { change } = setup(longOptions, LONG_ID, panel => <Profiler id="panel" onRender={onCommit}>{panel}</Profiler>)
    await screen.findByRole('heading', { name: 'Long recording, 3 hours' })
    const [first, second] = longSegments()

    act(() => change({ currentTime: first.start + 0.1 }))
    await waitFor(() => expect(screen.getByTestId('playing')).toBeTruthy())

    onCommit.mockClear()
    paragraphRenders.count = 0
    act(() => change({ currentTime: first.start + 0.2 }))
    act(() => change({ currentTime: first.start + 0.3 }))
    act(() => change({ currentTime: first.start + 0.4 }))
    expect(onCommit).not.toHaveBeenCalled()
    expect(paragraphRenders.count).toBe(0)

    act(() => change({ currentTime: second.start }))
    expect(paragraphRenders.count).toBe(2)
  })

  test('an edit renders only its paragraph once the data is back', async () => {
    setup()
    const paragraph = await text(MARK_SECOND)
    await userEvent.hover(paragraph)
    await userEvent.click(screen.getByRole('button', { name: 'Edit' }))
    const field = screen.getByRole('textbox', { name: 'Paragraph text' })
    await userEvent.type(field, '!')
    paragraphRenders.count = 0
    await userEvent.keyboard('{Control>}{Enter}{/Control}')
    await text(`${MARK_SECOND}!`)
    await act(() => new Promise(resolve => setTimeout(resolve, 20)))
    expect(paragraphRenders.count).toBeLessThan(8)
  })
})

describe('highlighting a speaker', () => {
  const turnOf = (paragraph: HTMLElement) => paragraph.closest('[data-speaker]')!
  const lit = () => [...document.querySelectorAll('[data-speaker][data-highlighted]')]

  test('marks every turn of that speaker and nothing else, and clearing unmarks them', async () => {
    const { highlight } = setup()
    await text(FIRST)
    act(() => highlight.set(SPEAKER_IDS.mark))
    expect(lit()).toEqual([turnOf(screen.getByText(MARK_FIRST)), turnOf(screen.getByText('Then we can close the import question next week.'))])
    act(() => highlight.set(SPEAKER_IDS.anna))
    expect(lit()).toHaveLength(3)
    expect(lit()).toContain(turnOf(screen.getByText(FIRST)))
    act(() => highlight.set(null))
    expect(lit()).toHaveLength(0)
  })

  test('speakers with no name are marked the same way, each on their own', async () => {
    const { client, highlight } = setup({}, DESIGN_REVIEW_ID)
    const ids = [...new Set((await client.getTranscript(DESIGN_REVIEW_ID)).segments.map(effectiveSpeaker))]
    await screen.findByRole('group', { name: 'Transcript text' })
    for (const id of ids) {
      act(() => highlight.set(id))
      expect(lit().length).toBeGreaterThan(0)
      expect(lit().every(turn => turn.getAttribute('data-speaker') === id)).toBe(true)
    }
  })

  test('a turn that comes with new data is marked too', async () => {
    const { highlight } = setup()
    await userEvent.hover(await text(MARK_FIRST))
    act(() => highlight.set(SPEAKER_IDS.mark))
    await userEvent.click(within(screen.getByRole('toolbar', { name: 'Paragraph' })).getByRole('button', { name: 'More' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
    await waitFor(() => expect(screen.queryByText(MARK_FIRST)).toBeNull())
    expect(turnOf(screen.getByText(MARK_SECOND)).hasAttribute('data-highlighted')).toBe(true)
  })

  test('the list does not scroll', async () => {
    const { highlight } = setup()
    await text(FIRST)
    const scroll = document.querySelector<HTMLElement>('[data-transcript-scroll]')!
    const scrollTo = vi.fn()
    scroll.scrollTo = scrollTo
    Element.prototype.scrollIntoView = vi.fn()
    act(() => highlight.set(SPEAKER_IDS.oliver))
    expect(scroll.scrollTop).toBe(0)
    expect(scrollTo).not.toHaveBeenCalled()
    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled()
  })

  test('on a long recording it commits nothing and renders no paragraph', async () => {
    const onCommit = vi.fn()
    const { highlight } = setup({ board: 'longRecording' }, 1000, panel => <Profiler id="panel" onRender={onCommit}>{panel}</Profiler>)
    await screen.findByRole('heading', { name: 'Long recording, 3 hours' })
    const ids = [...new Set(longSegments().map(effectiveSpeaker))]
    onCommit.mockClear()
    paragraphRenders.count = 0
    for (const id of ids) act(() => highlight.set(id))
    act(() => highlight.set(null))
    expect(onCommit).not.toHaveBeenCalled()
    expect(paragraphRenders.count).toBe(0)
  })
})

describe('editing', () => {
  const startEdit = async (value: string) => {
    await userEvent.dblClick(await text(value))
    return screen.getByRole('textbox', { name: 'Paragraph text' }) as HTMLTextAreaElement
  }

  test('one paragraph at a time: starting another saves the first', async () => {
    const { client } = setup()
    const save = vi.spyOn(client, 'updateSegmentText')
    const field = await startEdit(MARK_SECOND)
    await userEvent.type(field, ' Really.')
    await userEvent.dblClick(screen.getByText(MARK_FIRST))
    expect(save).toHaveBeenCalledExactlyOnceWith(WEEKLY_SYNC_ID, 8, `${MARK_SECOND} Really.`)
    expect(screen.getAllByRole('textbox', { name: 'Paragraph text' })).toHaveLength(1)
    expect((screen.getByRole('textbox', { name: 'Paragraph text' }) as HTMLTextAreaElement).value).toBe(MARK_FIRST)
  })

  test('the new text shows and survives the refresh', async () => {
    setup()
    const field = await startEdit(MARK_SECOND)
    await userEvent.type(field, ' Really.{Control>}{Enter}{/Control}')
    await text(`${MARK_SECOND} Really.`)
    await act(() => new Promise(resolve => setTimeout(resolve, 20)))
    expect(screen.getByText(`${MARK_SECOND} Really.`)).toBeTruthy()
  })

  test('a failed save puts the text back and says so', async () => {
    const { client } = setup()
    vi.spyOn(client, 'updateSegmentText').mockRejectedValue(new Error('Server error 500'))
    const field = await startEdit(MARK_SECOND)
    await userEvent.type(field, ' Really.{Control>}{Enter}{/Control}')
    await text('Failed to save edit: Server error 500')
    await text(MARK_SECOND)
  })

  test('Esc gives the focus back to the paragraph', async () => {
    setup()
    const field = await startEdit(MARK_SECOND)
    await userEvent.type(field, '{Escape}')
    await waitFor(() => expect(document.activeElement?.textContent).toContain(MARK_SECOND))
  })
})

describe('deleting', () => {
  test('More, Delete removes the segment', async () => {
    const { client } = setup()
    const remove = vi.spyOn(client, 'deleteSegment')
    await userEvent.hover(await text(MARK_SECOND))
    await userEvent.click(within(screen.getByRole('toolbar', { name: 'Paragraph' })).getByRole('button', { name: 'More' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
    expect(remove).toHaveBeenCalledExactlyOnceWith(WEEKLY_SYNC_ID, 8)
    await waitFor(() => expect(screen.queryByText(MARK_SECOND)).toBeNull())
  })
})

describe('copying', () => {
  // Chromium refuses navigator.clipboard here: the main process allows only the microphone.
  const clipboard = (writeClipboard: (text: string) => Promise<void>) => {
    vi.stubGlobal('electronAPI', createMockElectronAPI({ writeClipboard }))
    const browser = vi.fn(async () => { throw new Error('denied') })
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: browser }, configurable: true })
    return browser
  }

  test('Copy puts the paragraph on the clipboard through the main process and says so', async () => {
    const writeClipboard = vi.fn(async () => {})
    const browser = clipboard(writeClipboard)
    setup()
    await userEvent.hover(await text(MARK_SECOND))
    await userEvent.click(screen.getByRole('button', { name: 'Copy' }))
    expect(writeClipboard).toHaveBeenCalledExactlyOnceWith(MARK_SECOND)
    expect(browser).not.toHaveBeenCalled()
    await text('Copied')
  })

  test('a refused clipboard says so', async () => {
    clipboard(async () => { throw new Error('denied') })
    setup()
    await userEvent.hover(await text(MARK_SECOND))
    await userEvent.click(screen.getByRole('button', { name: 'Copy' }))
    await text('Copy failed')
  })

  test('Copy transcript puts the title and every turn on the clipboard, with speakers and times, and says so', async () => {
    const writeClipboard = vi.fn(async () => {})
    clipboard(writeClipboard)
    setup()
    await text(FIRST)
    await userEvent.click(screen.getByRole('button', { name: 'Copy transcript' }))
    const copied = (writeClipboard.mock.calls as unknown as [string][])[0][0]
    expect(copied.startsWith(`Weekly product sync\n\nAnna Petrova 00:00\n${FIRST}\n\nMark Ellis 00:05\n${MARK_FIRST}\n${MARK_SECOND}\n\n`)).toBe(true)
    expect(copied.endsWith("Great, thanks everyone. That's all for today.")).toBe(true)
    await text('Copied')
  })

  test('the sticky header copies the same', async () => {
    const writeClipboard = vi.fn(async () => {})
    clipboard(writeClipboard)
    setup()
    await text(FIRST)
    await userEvent.click(screen.getByRole('button', { name: 'Copy transcript' }))
    fireEvent.scroll(document.querySelector<HTMLElement>('[data-transcript-scroll]')!, { target: { scrollTop: 300 } })
    await userEvent.click(screen.getAllByRole('button', { name: 'Copy transcript' })[1])
    expect(writeClipboard).toHaveBeenCalledTimes(2)
    expect(writeClipboard.mock.calls[1]).toEqual(writeClipboard.mock.calls[0])
  })
})

describe('changing a speaker', () => {
  const openTurnMenu = async () => {
    await text(MARK_SECOND)
    await userEvent.click(screen.getAllByRole('button', { name: 'Mark Ellis' })[0])
    return screen.getByRole('dialog', { name: 'Change speaker' })
  }

  test('the menu lists named speakers of this recording, the current one selected, no New speaker', async () => {
    setup()
    const menu = within(await openTurnMenu())
    expect(menu.getAllByRole('option').map(row => row.textContent)).toEqual(expect.arrayContaining([expect.stringContaining('Anna Petrova')]))
    expect(menu.queryByText(/Unknown/)).toBeNull()
    expect(menu.queryByText(/New speaker/)).toBeNull()
    expect(menu.getByRole('option', { selected: true }).textContent).toContain('Mark Ellis')
    expect(menu.getByText('Show all speakers')).toBeTruthy()
  })

  test('the name of a turn changes all its segments', async () => {
    const { client } = setup()
    const assign = vi.spyOn(client, 'assignSpeaker')
    const menu = within(await openTurnMenu())
    await userEvent.click(menu.getByText('Anna Petrova'))
    expect(assign.mock.calls.map(([call]) => call)).toEqual([{ transcriptId: WEEKLY_SYNC_ID, segmentStarts: [5, 8], target: { id: SPEAKER_IDS.anna } }])
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Mark Ellis' })).toHaveLength(1))
  })

  test('Change speaker on a paragraph changes that segment, at the same menu', async () => {
    const { client } = setup()
    const assign = vi.spyOn(client, 'assignSpeaker')
    await userEvent.hover(await text(MARK_SECOND))
    await userEvent.click(within(screen.getByRole('toolbar', { name: 'Paragraph' })).getByRole('button', { name: 'More' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Change speaker' }))
    const menu = within(await screen.findByRole('dialog', { name: 'Change speaker' }))
    await userEvent.click(menu.getByText('Anna Petrova'))
    expect(assign.mock.calls.map(([call]) => call)).toEqual([{ transcriptId: WEEKLY_SYNC_ID, segmentStarts: [8], target: { id: SPEAKER_IDS.anna } }])
  })

  test('a second click on the name closes the menu, without opening it again', async () => {
    setup()
    await openTurnMenu()
    const name = screen.getAllByRole('button', { name: 'Mark Ellis' })[0]
    const reopened: Node[] = []
    const watch = new MutationObserver(records => records.forEach(record => record.addedNodes.forEach(node => {
      if (node instanceof Element && (node.matches('[role="dialog"]') || node.querySelector('[role="dialog"]'))) reopened.push(node)
    })))
    watch.observe(document.body, { childList: true, subtree: true })
    await userEvent.click(name)
    await new Promise(resolve => setTimeout(resolve, 50))
    watch.disconnect()
    expect(reopened).toEqual([])
    expect(screen.queryByRole('dialog', { name: 'Change speaker' })).toBeNull()
    expect(name.getAttribute('aria-expanded')).toBe('false')
  })

  test('the current speaker only closes the menu', async () => {
    const { client } = setup()
    const assign = vi.spyOn(client, 'assignSpeaker')
    const menu = within(await openTurnMenu())
    await userEvent.click(menu.getByRole('option', { selected: true }))
    expect(assign).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  test('Undo gives a turn back to the speaker it had', async () => {
    const { client } = setup()
    const menu = within(await openTurnMenu())
    await userEvent.click(menu.getByText('Anna Petrova'))
    await text('Assigned to Anna Petrova')
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(async () => {
      const { segments } = await client.getTranscript(WEEKLY_SYNC_ID)
      expect(segments.filter(s => [5, 8].includes(s.start)).map(effectiveSpeaker)).toEqual([SPEAKER_IDS.mark, SPEAKER_IDS.mark])
    })
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Mark Ellis' })).toHaveLength(2))
  })

  test('Undo gives one paragraph back', async () => {
    const { client } = setup()
    const undo = vi.spyOn(client, 'undoSpeakerAssignment')
    await userEvent.hover(await text(MARK_SECOND))
    await userEvent.click(within(screen.getByRole('toolbar', { name: 'Paragraph' })).getByRole('button', { name: 'More' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Change speaker' }))
    const menu = within(await screen.findByRole('dialog', { name: 'Change speaker' }))
    await userEvent.click(menu.getByText('Anna Petrova'))
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(undo).toHaveBeenCalledOnce())
    expect(undo.mock.calls[0][0]).toEqual({ transcriptId: WEEKLY_SYNC_ID, segmentStarts: [8], speakerId: SPEAKER_IDS.mark, editedSegmentStarts: [] })
  })

  test('Undo leaves a paragraph whose speaker was set by hand before marked so', async () => {
    const { client } = setup()
    await client.assignSpeaker({ transcriptId: WEEKLY_SYNC_ID, segmentStarts: [8], target: { id: SPEAKER_IDS.mark } })
    const undo = vi.spyOn(client, 'undoSpeakerAssignment')
    await userEvent.hover(await text(MARK_SECOND))
    await userEvent.click(within(screen.getByRole('toolbar', { name: 'Paragraph' })).getByRole('button', { name: 'More' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Change speaker' }))
    const menu = within(await screen.findByRole('dialog', { name: 'Change speaker' }))
    await userEvent.click(menu.getByText('Anna Petrova'))
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(undo).toHaveBeenCalledOnce())
    expect(undo.mock.calls[0][0].editedSegmentStarts).toEqual([8])
    const { segments } = await client.getTranscript(WEEKLY_SYNC_ID)
    expect(segments.find(s => s.start === 8)?.speaker_edited).toBe(true)
  })

  test('a failed change says so', async () => {
    setup({ overrides: { assignSpeaker: () => Promise.reject(new ApiError(500, 'No')) } })
    const menu = within(await openTurnMenu())
    await userEvent.click(menu.getByText('Anna Petrova'))
    await text('Failed to change speaker: No')
  })

  test('Show all speakers asks for the list', async () => {
    const { onShowAllSpeakers } = setup()
    const menu = within(await openTurnMenu())
    await userEvent.click(menu.getByText('Show all speakers'))
    expect(onShowAllSpeakers).toHaveBeenCalledWith(expect.objectContaining({ currentId: expect.any(String), segmentStarts: expect.any(Array) }))
  })


  test('closing gives the focus back to the name', async () => {
    setup()
    await openTurnMenu()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(document.activeElement).toBe(screen.getAllByRole('button', { name: 'Mark Ellis' })[0]))
  })
})

describe('renaming', () => {
  const titleButton = () => screen.findByRole('button', { name: 'Weekly product sync' })

  test('Enter saves the trimmed title', async () => {
    const { client } = setup()
    const rename = vi.spyOn(client, 'updateTranscriptTitle')
    await userEvent.click(await titleButton())
    await userEvent.keyboard('  Renamed  {Enter}')
    expect(rename).toHaveBeenCalledExactlyOnceWith(WEEKLY_SYNC_ID, 'Renamed')
    await screen.findByRole('heading', { name: 'Renamed' })
  })

  test('an empty title brings the old one back and sends nothing', async () => {
    const { client } = setup()
    const rename = vi.spyOn(client, 'updateTranscriptTitle')
    await userEvent.click(await titleButton())
    await userEvent.keyboard('{Backspace}{Enter}')
    expect(rename).not.toHaveBeenCalled()
    await titleButton()
  })

  test('a failed rename brings the old title back and says so', async () => {
    const { client } = setup()
    vi.spyOn(client, 'updateTranscriptTitle').mockRejectedValue(new Error('Server error 500'))
    await userEvent.click(await titleButton())
    await userEvent.keyboard('Renamed{Enter}')
    await text('Failed to rename: Server error 500')
    await titleButton()
  })
})

describe('selecting text', () => {
  const select = (node: Node) => {
    const selection = window.getSelection()!
    const range = document.createRange()
    range.selectNodeContents(node)
    Range.prototype.getClientRects = () => [{ left: 10, top: 100, width: 120, height: 20, right: 130, bottom: 120, x: 10, y: 100, toJSON: () => {} }] as unknown as DOMRectList
    selection.removeAllRanges()
    selection.addRange(range)
    act(() => { fireEvent.mouseUp(document) })
  }
  const bar = () => screen.queryByRole('toolbar', { name: 'Selected text' })

  test('a selection in the text shows Copy, Highlight and Comment', async () => {
    setup()
    select(await text(MARK_SECOND))
    await waitFor(() => expect(bar()).toBeTruthy())
    expect(within(bar()!).getAllByRole('button').map(button => button.textContent!.trim())).toEqual(['Copy', 'Highlight', 'Comment'])
  })

  test('Copy copies the selection and clears it', async () => {
    const writeClipboard = vi.fn(async () => {})
    vi.stubGlobal('electronAPI', createMockElectronAPI({ writeClipboard }))
    setup()
    select(await text(MARK_SECOND))
    await userEvent.click(within(bar()!).getByRole('button', { name: 'Copy' }))
    expect(writeClipboard).toHaveBeenCalledExactlyOnceWith(MARK_SECOND)
    await text('Copied')
    expect(window.getSelection()!.isCollapsed).toBe(true)
  })

  test('clearing the selection hides the bar', async () => {
    setup()
    select(await text(MARK_SECOND))
    expect(bar()).toBeTruthy()
    act(() => {
      window.getSelection()!.removeAllRanges()
      document.dispatchEvent(new Event('selectionchange'))
    })
    expect(bar()).toBeNull()
  })

  test('a selection outside the list shows nothing', async () => {
    setup()
    await text(MARK_SECOND)
    select(screen.getByRole('heading', { name: 'Weekly product sync' }))
    expect(bar()).toBeNull()
  })

  test('nothing shows during an edit', async () => {
    setup()
    const other = await text(MARK_FIRST)
    await userEvent.dblClick(await text(MARK_SECOND))
    select(other)
    // Selecting moved nothing else: the field is still there.
    expect(bar()).toBeNull()
  })
})

describe('highlights', () => {
  const select = (node: Node) => {
    const selection = window.getSelection()!
    const range = document.createRange()
    range.selectNodeContents(node)
    Range.prototype.getClientRects = () => [{ left: 10, top: 100, width: 120, height: 20, right: 130, bottom: 120, x: 10, y: 100, toJSON: () => {} }] as unknown as DOMRectList
    selection.removeAllRanges()
    selection.addRange(range)
    act(() => { fireEvent.mouseUp(document) })
  }
  const bar = () => screen.queryByRole('toolbar', { name: 'Selected text' })
  const barButton = (name: string) => within(bar()!).getByRole('button', { name })
  const marks = () => [...document.querySelectorAll('mark')].map(mark => mark.textContent)
  // "Retry for failed jobs" (words 0-3) of the paragraph at 8.
  const RETRY = { id: 5, comment: 'Ask Mark\nabout retries', pieces: [{ segment_start: 8, first_word: 0, last_word: 3 }] }

  test('Highlight marks the selected words, and over them the bar takes them out', async () => {
    const { client } = setup()
    select(await text(MARK_SECOND))
    await userEvent.click(barButton('Highlight'))
    await waitFor(() => expect(marks()).toEqual([MARK_SECOND]))
    expect(window.getSelection()!.isCollapsed).toBe(true)
    expect((await client.listHighlights(WEEKLY_SYNC_ID)).map(h => h.pieces)).toEqual([[{ segment_start: 8, first_word: 0, last_word: 8 }]])

    select(document.querySelector('mark')!)
    expect(within(bar()!).getAllByRole('button').map(button => button.textContent!.trim())).toEqual(['Copy', 'Remove', 'Comment'])
    await userEvent.click(barButton('Remove highlight'))
    await waitFor(() => expect(marks()).toEqual([]))
  })

  test('Comment highlights and opens the field; the comment saved shows its icon', async () => {
    const { client } = setup()
    select(await text(MARK_SECOND))
    await userEvent.click(barButton('Comment'))
    const field = await screen.findByRole('textbox', { name: 'Comment' })
    await waitFor(() => expect(document.activeElement).toBe(field))
    await userEvent.type(field, 'Check{Shift>}{Enter}{/Shift}twice')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(async () => expect((await client.listHighlights(WEEKLY_SYNC_ID))[0].comment).toBe('Check\ntwice'))
    expect(document.querySelector('mark')!.querySelector('[aria-label="Comment"]')).toBeTruthy()
  })

  test('Comment opens the field once the new marks are drawn, frames after the answer', async () => {
    // Under load the new list reaches the paragraphs well after the next frame.
    const setQueryData = QueryClient.prototype.setQueryData
    const later = vi.spyOn(QueryClient.prototype, 'setQueryData').mockImplementation(function (this: QueryClient, ...args: Parameters<QueryClient['setQueryData']>) {
      if (args[0].at(-1) !== 'highlights') return setQueryData.apply(this, args)
      setTimeout(() => setQueryData.apply(this, args), 100)
      return undefined
    })
    try {
      setup()
      select(await text(MARK_SECOND))
      await userEvent.click(barButton('Comment'))
      const field = await screen.findByRole('textbox', { name: 'Comment' }, { timeout: 2000 })
      expect(screen.getByRole('dialog', { name: 'Highlight' }).contains(field)).toBe(true)
      expect(document.querySelector('mark')!.hasAttribute('data-open')).toBe(true)
    } finally {
      later.mockRestore()
    }
  })

  test('a click on a highlight opens its card: the comment, and Remove highlight', async () => {
    const { client } = setup({ highlights: { [WEEKLY_SYNC_ID]: [RETRY] } })
    await waitFor(() => expect(marks()).toEqual(['Retry for failed jobs']))
    const mark = document.querySelector('mark')!
    await userEvent.click(mark)
    const card = await screen.findByRole('dialog', { name: 'Highlight' })
    expect(within(card).getByText(/Ask Mark/).textContent).toBe('Ask Mark\nabout retries')
    expect(mark.hasAttribute('data-open')).toBe(true)
    await userEvent.click(within(card).getByRole('button', { name: 'Remove highlight' }))
    await waitFor(() => expect(marks()).toEqual([]))
    expect(await client.listHighlights(WEEKLY_SYNC_ID)).toEqual([])
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Highlight' })).toBeNull())
  })

  test('Copy of a selection over a highlight is the plain text', async () => {
    const writeClipboard = vi.fn(async () => {})
    vi.stubGlobal('electronAPI', createMockElectronAPI({ writeClipboard }))
    setup({ highlights: { [WEEKLY_SYNC_ID]: [RETRY] } })
    await waitFor(() => expect(marks()).toEqual(['Retry for failed jobs']))
    select(document.querySelector('[data-segment-start="8"] [data-transcript-text]')!)
    await userEvent.click(barButton('Copy'))
    expect(writeClipboard).toHaveBeenCalledExactlyOnceWith(MARK_SECOND)
  })

  test('an edit of the paragraph keeps no mark on words counted anew until the answer', async () => {
    setup({ highlights: { [WEEKLY_SYNC_ID]: [RETRY] } })
    await waitFor(() => expect(marks()).toEqual(['Retry for failed jobs']))
    await userEvent.dblClick(document.querySelector('mark')!)
    const field = await screen.findByRole('textbox', { name: 'Paragraph text' })
    await userEvent.clear(field)
    await userEvent.type(field, 'Something else entirely.{Control>}{Enter}{/Control}')
    await text('Something else entirely.')
    await waitFor(() => expect(marks()).toEqual([]))
  })

  test('in the queue the highlights cannot change: the bar is off, the card read only', async () => {
    const job = { ...QUEUE_JOB, kind: 'identify_speakers' as const, transcript_id: WEEKLY_SYNC_ID }
    setup({ highlights: { [WEEKLY_SYNC_ID]: [RETRY] }, overrides: { getQueue: async () => queueSnapshot({ jobs: [job] }) } })
    await screen.findByText(/^Waiting to identify speakers/)
    select(await text('Right. The queue work landed, and so far nobody has reported a crash.'))
    for (const name of ['Highlight', 'Comment']) expect((barButton(name) as HTMLButtonElement).disabled).toBe(true)
    act(() => { window.getSelection()!.removeAllRanges() })
    await userEvent.click(document.querySelector('mark')!)
    const card = await screen.findByRole('dialog', { name: 'Highlight' })
    expect(within(card).queryAllByRole('button')).toEqual([])
  })
})

describe('keyboard', () => {
  const tabToList = async () => {
    await text(MARK_SECOND)
    // Pin, Export, More, the title and Link to event are before the list in the page.
    screen.getByRole('button', { name: 'Link to event' }).focus()
    await userEvent.tab()
    return document.activeElement as HTMLElement
  }
  // The button of a turn: the avatar and the name.
  const speakerButton = (name: string) => screen.getAllByRole('button', { name }).find(button => button === document.activeElement)

  test('the list is one stop of Tab', async () => {
    setup()
    const first = await tabToList()
    expect(first).toBe(speakerButton('Anna Petrova'))
    await userEvent.tab({ shift: true })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Link to event' }))
  })

  test('arrows go over the rows and stop at the ends', async () => {
    setup()
    await tabToList()
    await userEvent.keyboard('{ArrowUp}')
    expect(document.activeElement).toBe(speakerButton('Anna Petrova'))
    await userEvent.keyboard('{ArrowDown}{ArrowDown}')
    expect(document.activeElement!.textContent).toContain(FIRST)
    await userEvent.keyboard('{ArrowDown}')
    expect(document.activeElement).toBe(speakerButton('Mark Ellis'))
  })

  test('the bar of a focused paragraph shows, and Enter starts the edit', async () => {
    // jsdom does not work out :focus-visible.
    const matches = Element.prototype.matches
    vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, selector: string) {
      return selector === ':focus-visible' || matches.call(this, selector)
    })
    setup()
    await tabToList()
    await userEvent.keyboard('{ArrowDown}{ArrowDown}')
    expect(screen.getByRole('toolbar', { name: 'Paragraph' })).toBeTruthy()
    await userEvent.keyboard('{Enter}')
    expect(screen.getByRole('textbox', { name: 'Paragraph text' })).toBeTruthy()
    expect(screen.queryByRole('toolbar', { name: 'Paragraph' })).toBeNull()
    vi.restoreAllMocks()
  })

  test('coming back goes to the row it was on', async () => {
    setup()
    await tabToList()
    await userEvent.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}')
    const row = document.activeElement
    await userEvent.tab({ shift: true })
    await userEvent.tab()
    expect(document.activeElement).toBe(row)
  })
})

describe('scrolling', () => {
  const scrollArea = () => document.querySelector<HTMLElement>('[data-transcript-scroll]')!

  test('the sticky header appears once the header has scrolled away', async () => {
    setup()
    await text(FIRST)
    expect(screen.getAllByRole('button', { name: 'Pin' })).toHaveLength(1)
    fireEvent.scroll(scrollArea(), { target: { scrollTop: 300 } })
    expect(screen.getAllByRole('button', { name: 'Pin' })).toHaveLength(2)
    fireEvent.scroll(scrollArea(), { target: { scrollTop: 0 } })
    expect(screen.getAllByRole('button', { name: 'Pin' })).toHaveLength(1)
  })

  test('the sticky header of a recording whose job runs says its step and how long it has run', async () => {
    const job = { ...QUEUE_JOB, kind: 'identify_speakers' as const, transcript_id: WEEKLY_SYNC_ID, status: 'running' as const }
    setup({
      overrides: {
        getQueue: async () => queueSnapshot({
          running_job_id: job.id, step: 'Identifying speakers…', progress: { fraction: 0.6, elapsed: 72, remaining: 40 }, jobs: [job],
        }),
      },
    })
    await text(FIRST)
    fireEvent.scroll(scrollArea(), { target: { scrollTop: 300 } })
    await waitFor(() => expect(screen.getAllByText('1m 12s').some(time => time.closest('header'))).toBe(true))
    const bar = screen.getAllByText('1m 12s').find(time => time.closest('header'))!
    expect(bar.closest('header')!.textContent).toContain('Identifying speakers…')
  })

  test('the sticky header of a recording waiting in the queue says nothing more', async () => {
    const job = { ...QUEUE_JOB, kind: 'transcribe_again' as const, transcript_id: WEEKLY_SYNC_ID }
    setup({ overrides: { getQueue: async () => queueSnapshot({ jobs: [job] }) } })
    await text(FIRST)
    fireEvent.scroll(scrollArea(), { target: { scrollTop: 300 } })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(screen.queryByText(/^\d+m \d+s$/)).toBeNull()
  })

  test('new data keeps the place: the list is not rebuilt', async () => {
    const { client } = setup()
    const row = await text(MARK_FIRST)
    fireEvent.scroll(scrollArea(), { target: { scrollTop: 300 } })
    const assign = vi.spyOn(client, 'updateSegmentText')
    await userEvent.dblClick(await text(MARK_SECOND))
    await userEvent.keyboard('!{Control>}{Enter}{/Control}')
    await text(`${MARK_SECOND}!`)
    await act(() => new Promise(resolve => setTimeout(resolve, 20)))
    expect(assign).toHaveBeenCalledOnce()
    expect(scrollArea().scrollTop).toBe(300)
    expect(row.isConnected).toBe(true)
  })
})

test('opening another recording starts clean', async () => {
  const client = createFixtureClient({ board: 'longRecording' })
  const { playback } = fakePlayback()
  function Switch() {
    const [id, setId] = useState(WEEKLY_SYNC_ID)
    return <><button onClick={() => setId(1000)}>other</button><TranscriptPanel transcriptId={id} playback={playback} /></>
  }
  render(<ApiProvider client={client}><OverlayProvider><Switch /></OverlayProvider></ApiProvider>)
  await userEvent.dblClick(await text(MARK_SECOND))
  await userEvent.click(screen.getByRole('button', { name: 'other' }))
  await screen.findByRole('heading', { name: 'Long recording, 3 hours' })
  expect(screen.queryByRole('textbox', { name: 'Paragraph text' })).toBeNull()
})

describe('Export', () => {
  const prepare = async (settings: Partial<ElectronSettings> = {}, result: ExportResult = { status: 'saved' }) => {
    const saveExport = vi.fn(async (_request: ExportRequest) => result)
    const bridge = createMockElectronAPI({ saveExport })
    await bridge.writeSettings({ ...DEFAULT_SETTINGS, ...settings })
    vi.stubGlobal('electronAPI', bridge)
    return saveExport
  }
  const LABELS = { txt: 'Plain text', md: 'Markdown', json: 'JSON' } as const
  const press = async (format: keyof typeof LABELS = 'json') => {
    await userEvent.click(await screen.findByRole('button', { name: 'Export' }))
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Export' })).getByRole('button', { name: LABELS[format] }))
  }
  const sent = (saveExport: ReturnType<typeof vi.fn>) => saveExport.mock.calls[0][0] as ExportRequest
  const sentJson = (saveExport: ReturnType<typeof vi.fn>) => JSON.parse(sent(saveExport).text)

  afterEach(() => vi.unstubAllGlobals())

  test.each([
    ['txt', 'Weekly product sync\n\n'],
    ['md', '# Weekly product sync\n\n'],
    ['json', '{\n  "title": "Weekly product sync"'],
  ] as const)('%s from the sheet hands over that format and says it is done', async (format, start) => {
    const saveExport = await prepare()
    setup()
    await press(format)
    await screen.findByText('Exported')
    const request = sent(saveExport)
    expect(request.title).toBe('Weekly product sync')
    expect(request.format).toBe(format)
    expect(request.text.startsWith(start)).toBe(true)
  })

  test('Options are kept in the settings for the next export', async () => {
    await prepare()
    setup()
    await userEvent.click(await screen.findByRole('button', { name: 'Export' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Options' }))
    for (const name of ['Notes', 'Timestamps']) await userEvent.click(await screen.findByRole('switch', { name }))
    await waitFor(async () => expect(await window.electronAPI.readSettings()).toMatchObject({ exportNotes: true, exportTimestamps: false }))
  })

  test.each([
    ['txt', 'Weekly product sync\n\n'],
    ['md', '# Weekly product sync\n\n'],
  ] as const)('the note alone in %s: the title and the note, no turns', async (format, start) => {
    const saveExport = await prepare({ exportTranscript: false, exportNotes: true })
    setup()
    await press(format)
    await waitFor(() => expect(saveExport).toHaveBeenCalled())
    const { text } = sent(saveExport)
    expect(text.startsWith(start)).toBe(true)
    expect(text).not.toContain(FIRST)
    expect(text).not.toMatch(/^#? ?Notes$/m)
  })

  test('the note alone in JSON: title, language and note', async () => {
    const saveExport = await prepare({ exportTranscript: false, exportNotes: true })
    setup()
    await press()
    await waitFor(() => expect(saveExport).toHaveBeenCalled())
    expect(Object.keys(sentJson(saveExport))).toEqual(['title', 'language', 'note'])
  })

  test('the note alone keeps its headings in Markdown', async () => {
    const saveExport = await prepare({ exportTranscript: false, exportNotes: true })
    const Typed = () => {
      const keep = useKeepNote()
      useEffect(() => keep(WEEKLY_SYNC_ID, { type: 'doc', content: [{ type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Decisions' }] }] }), [keep])
      return null
    }
    setup({}, WEEKLY_SYNC_ID, panel => <><Typed />{panel}</>)
    await press('md')
    await waitFor(() => expect(saveExport).toHaveBeenCalled())
    expect(sent(saveExport).text).toBe('# Weekly product sync\n\n# Decisions\n')
  })

  test('without speech Export saves the note, whatever Notes says', async () => {
    const saveExport = await prepare()
    const client = createFixtureClient()
    const transcript = await client.getTranscript(WEEKLY_SYNC_ID)
    vi.spyOn(client, 'getTranscript').mockResolvedValue({ ...transcript, segments: [] })
    const { playback } = fakePlayback()
    render(<ApiProvider client={client}><OverlayProvider><TranscriptPanel transcriptId={WEEKLY_SYNC_ID} playback={playback} /></OverlayProvider></ApiProvider>)
    await text('No speech in this recording')
    await waitFor(() => expect((screen.getByRole('button', { name: 'Export' }) as HTMLButtonElement).disabled).toBe(false))
    await press()
    await waitFor(() => expect(saveExport).toHaveBeenCalled())
    expect(Object.keys(sentJson(saveExport))).toEqual(['title', 'language', 'note'])
  })

  // Nothing said and no note written: what is left is the audio, if it is there.
  const silent = async ({ audio }: { audio: boolean }) => {
    const client = createFixtureClient()
    const transcript = await client.getTranscript(WEEKLY_SYNC_ID)
    vi.spyOn(client, 'getTranscript').mockResolvedValue({ ...transcript, segments: [], audio_path: audio ? transcript.audio_path : '' })
    vi.spyOn(client, 'getNote').mockResolvedValue({ content: null, updated_at: null, version: null, writer: null })
    const { playback } = fakePlayback()
    render(<ApiProvider client={client}><OverlayProvider><TranscriptPanel transcriptId={WEEKLY_SYNC_ID} playback={playback} /></OverlayProvider></ApiProvider>)
    await text('No speech in this recording')
  }

  test('without speech, a note or audio there is nothing to export', async () => {
    await prepare()
    await silent({ audio: false })
    expect((screen.getByRole('button', { name: 'Export' }) as HTMLButtonElement).disabled).toBe(true)
  })

  test('without speech and a note, the audio can still be saved', async () => {
    await prepare()
    const saveAudioExport = vi.spyOn(window.electronAPI, 'saveAudioExport')
    await silent({ audio: true })
    await userEvent.click(screen.getByRole('button', { name: 'Export' }))
    const sheet = await screen.findByRole('dialog', { name: 'Export' })
    expect((within(sheet).getByRole('button', { name: 'JSON' }) as HTMLButtonElement).disabled).toBe(true)
    await userEvent.click(within(sheet).getByRole('button', { name: 'Audio' }))
    await waitFor(() => expect(saveAudioExport).toHaveBeenCalledOnce())
  })

  describe('Audio', () => {
    const pressAudio = async () => {
      await userEvent.click(await screen.findByRole('button', { name: 'Export' }))
      await userEvent.click(within(await screen.findByRole('dialog', { name: 'Export' })).getByRole('button', { name: 'Audio' }))
    }

    test('hands over the recording, not its text, and says it is done', async () => {
      const saveExport = await prepare()
      const saveAudioExport = vi.spyOn(window.electronAPI, 'saveAudioExport')
      setup()
      await pressAudio()
      await screen.findByText('Exported')
      expect(saveAudioExport).toHaveBeenCalledOnce()
      expect(saveAudioExport.mock.calls[0][0]).toEqual({ title: 'Weekly product sync', transcriptId: WEEKLY_SYNC_ID })
      expect(saveExport).not.toHaveBeenCalled()
    })

    test('shows that it is exporting from the dialog closing until the file is written', async () => {
      await prepare()
      let finish!: (result: ExportResult) => void
      vi.spyOn(window.electronAPI, 'saveAudioExport').mockImplementation((_request, onWriting) => {
        onWriting?.()
        return new Promise(resolve => { finish = resolve })
      })
      setup()
      await pressAudio()
      await screen.findByText('Exporting audio…')
      act(() => finish({ status: 'saved' }))
      await screen.findByText('Exported')
      await waitFor(() => expect(screen.queryByText('Exporting audio…')).toBeNull())
    })

    test('a quick one has no progress toast, only Exported', async () => {
      await prepare()
      setup()
      await pressAudio()
      await screen.findByText('Exported')
      await new Promise(resolve => setTimeout(resolve, 500))
      expect(screen.queryByText('Exporting audio…')).toBeNull()
    })

    test('a cancelled dialog says nothing', async () => {
      await prepare()
      const saveAudioExport = vi.spyOn(window.electronAPI, 'saveAudioExport').mockResolvedValue({ status: 'canceled' })
      setup()
      await pressAudio()
      await waitFor(() => expect(saveAudioExport).toHaveBeenCalled())
      expect(screen.queryByText('Exported')).toBeNull()
      expect(screen.queryByText('Exporting audio…')).toBeNull()
    })

    test('a failure says why', async () => {
      await prepare()
      vi.spyOn(window.electronAPI, 'saveAudioExport').mockImplementation(async (_request, onWriting) => {
        onWriting?.()
        return { status: 'failed', message: 'Audio file not found' }
      })
      setup()
      await pressAudio()
      await screen.findByText('Failed to export: Audio file not found')
      await waitFor(() => expect(screen.queryByText('Exporting audio…')).toBeNull())
    })
  })

  test('follows the settings of what goes in', async () => {
    const saveExport = await prepare({ exportTimestamps: false, exportSpeakers: false })
    setup()
    await press()
    await waitFor(() => expect(saveExport).toHaveBeenCalled())
    expect(Object.keys(sentJson(saveExport).segments[0])).toEqual(['text'])
  })

  test('leaves the note out unless asked', async () => {
    const saveExport = await prepare()
    setup()
    await press()
    await waitFor(() => expect(saveExport).toHaveBeenCalled())
    expect('note' in sentJson(saveExport)).toBe(false)
  })

  test('with notes on, the note goes in', async () => {
    const saveExport = await prepare({ exportNotes: true })
    setup()
    await press('md')
    await waitFor(() => expect(saveExport).toHaveBeenCalled())
    expect(sent(saveExport).text).toMatch(/^# Notes$/m)
  })

  test.each([['md', '## Decisions'], ['txt', '# Decisions']] as const)('in %s a heading of the note reads %s', async (format, line) => {
    const saveExport = await prepare({ exportNotes: true })
    const Typed = () => {
      const keep = useKeepNote()
      useEffect(() => keep(WEEKLY_SYNC_ID, { type: 'doc', content: [{ type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Decisions' }] }] }), [keep])
      return null
    }
    setup({}, WEEKLY_SYNC_ID, panel => <><Typed />{panel}</>)
    await press(format)
    await waitFor(() => expect(saveExport).toHaveBeenCalled())
    expect(sent(saveExport).text.endsWith(`\n\n${line}\n`)).toBe(true)
  })

  test('the note goes in as the editor has it, saved or not', async () => {
    const saveExport = await prepare({ exportNotes: true })
    const Typed = () => {
      const keep = useKeepNote()
      useEffect(() => keep(WEEKLY_SYNC_ID, { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Not saved yet' }] }] }), [keep])
      return null
    }
    setup({}, WEEKLY_SYNC_ID, panel => <><Typed />{panel}</>)
    await press()
    await waitFor(() => expect(saveExport).toHaveBeenCalled())
    expect(sentJson(saveExport).note).toBe('Not saved yet')
  })

  test('highlights go in as the editor shows them, or not with Highlights off', async () => {
    const retry = { id: 5, comment: 'Ask Mark', pieces: [{ segment_start: 8, first_word: 0, last_word: 3 }] }
    const saveExport = await prepare({})
    setup({ highlights: { [WEEKLY_SYNC_ID]: [retry] } })
    await press('md')
    await waitFor(() => expect(saveExport).toHaveBeenCalled())
    expect(sent(saveExport).text).toContain('==Retry for failed jobs==[^1] works too')
    expect(sent(saveExport).text).toMatch(/^\[\^1\]: Ask Mark$/m)
  })

  test('with Highlights off the export has none', async () => {
    const retry = { id: 5, comment: 'Ask Mark', pieces: [{ segment_start: 8, first_word: 0, last_word: 3 }] }
    const saveExport = await prepare({ exportHighlights: false })
    setup({ highlights: { [WEEKLY_SYNC_ID]: [retry] } })
    await press()
    await waitFor(() => expect(saveExport).toHaveBeenCalled())
    expect(sentJson(saveExport)).not.toHaveProperty('highlights')
  })

  test('a note that cannot be read stops the export', async () => {
    const saveExport = await prepare({ exportNotes: true })
    const { client } = setup()
    vi.spyOn(client, 'getNote').mockRejectedValue(new Error('backend is gone'))
    await press()
    await screen.findByText('Failed to export: backend is gone')
    expect(saveExport).not.toHaveBeenCalled()
  })

  test('a cancelled dialog says nothing', async () => {
    const saveExport = await prepare({}, { status: 'canceled' })
    setup()
    await press()
    await waitFor(() => expect(saveExport).toHaveBeenCalled())
    await act(async () => { await Promise.resolve() })
    expect(screen.queryByText('Exported')).toBeNull()
    expect(screen.queryByText(/Failed to export/)).toBeNull()
  })

  test('a failed write says why', async () => {
    await prepare({}, { status: 'failed', message: 'disk full' })
    setup()
    await press()
    await screen.findByText('Failed to export: disk full')
  })
})

describe('a recording without speakers', () => {
  const withoutSpeakers = (): FixtureOptions => {
    const base = createFixtureClient()
    return {
      overrides: {
        getTranscript: async id => {
          const transcript = await base.getTranscript(id)
          return { ...transcript, diarized: false, segments: transcript.segments.map(segment => ({ ...segment, speaker_resolved: null, unassigned: true })) }
        },
      },
    }
  }

  test('shows its paragraphs with no speaker to name or change', async () => {
    setup(withoutSpeakers())
    const paragraph = await text(FIRST)
    expect(screen.queryByText('Unassigned')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Unassigned' })).toBeNull()
    await userEvent.hover(paragraph)
    await userEvent.click(within(screen.getByRole('toolbar', { name: 'Paragraph' })).getByRole('button', { name: 'More' }))
    expect(await screen.findByRole('menuitem', { name: 'Delete' })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: 'Change speaker' })).toBeNull()
  })

  test('a long one is drawn in blocks without a speaker over any', async () => {
    const base = createFixtureClient()
    setup({
      overrides: {
        getTranscript: async id => {
          const transcript = await base.getTranscript(id)
          return { ...transcript, diarized: false, segments: longSegments().map(segment => ({ ...segment, speaker_resolved: null, unassigned: true })) }
        },
      },
    })
    const list = await screen.findByRole('group', { name: 'Transcript text' })
    await waitFor(() => expect(list.querySelectorAll('[data-transcript-text]').length).toBe(longSegments().length))
    expect(list.querySelectorAll('[data-speaker]').length).toBeGreaterThan(1)
    expect(within(list).queryByText('Unassigned')).toBeNull()
  })

  test('exports its paragraphs with no speaker', async () => {
    const saveExport = vi.fn(async (_request: ExportRequest): Promise<ExportResult> => ({ status: 'saved' }))
    const bridge = createMockElectronAPI({ saveExport })
    await bridge.writeSettings(DEFAULT_SETTINGS)
    vi.stubGlobal('electronAPI', bridge)
    try {
      setup(withoutSpeakers())
      for (const [label, format] of [['Plain text', 'txt'], ['Markdown', 'md'], ['JSON', 'json']] as const) {
        await userEvent.click(await screen.findByRole('button', { name: 'Export' }))
        await userEvent.click(within(await screen.findByRole('dialog', { name: 'Export' })).getByRole('button', { name: label }))
        await waitFor(() => expect(saveExport.mock.calls.some(([request]) => request.format === format)).toBe(true))
      }
      const sent = Object.fromEntries(saveExport.mock.calls.map(([request]) => [request.format, request.text]))
      expect(sent.txt).not.toMatch(/Unassigned/)
      expect(sent.md).not.toMatch(/Unassigned/)
      expect(sent.txt.split('\n')[2]).toBe(FIRST)
      expect(JSON.parse(sent.json).segments.every((row: { speaker: unknown }) => row.speaker === null)).toBe(true)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('transcribe again', () => {
  test('More → Transcribe again queues a job; the text is then read only', async () => {
    const transcribeAgain = vi.fn(createFixtureClient().transcribeAgain)
    setup({ overrides: { transcribeAgain } })
    await text(FIRST)
    await userEvent.click(screen.getAllByRole('button', { name: 'More' })[0])
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Transcribe again' }))
    const dialog = await screen.findByRole('dialog', { name: /Transcribe ".*" again/ })
    expect(within(dialog).getByText(/replaces the text and speakers.*highlights and comments/)).toBeTruthy()
    const confirm = within(dialog).getByRole('button', { name: 'Transcribe again' })
    await waitFor(() => expect(confirm.hasAttribute('disabled')).toBe(false))
    await userEvent.click(confirm)
    await waitFor(() => expect(transcribeAgain).toHaveBeenCalledOnce())
    expect(transcribeAgain.mock.calls[0][0]).toBe(WEEKLY_SYNC_ID)
  })

  test('Transcribe again counts the paragraphs corrected by hand', async () => {
    setup()
    await userEvent.dblClick(await text(MARK_SECOND))
    await userEvent.type(screen.getByRole('textbox', { name: 'Paragraph text' }), ' Really.{Control>}{Enter}{/Control}')
    await text(`${MARK_SECOND} Really.`)
    await userEvent.click(screen.getAllByRole('button', { name: 'More' })[0])
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Transcribe again' }))
    const dialog = await screen.findByRole('dialog', { name: /Transcribe ".*" again/ })
    await waitFor(() => expect(within(dialog).getByText(/with your edits and speaker changes in 1 paragraph, highlights/)).toBeTruthy())
  })

  test('a recording in the queue cannot be edited and says why', async () => {
    const job = { ...QUEUE_JOB, kind: 'transcribe_again' as const, transcript_id: WEEKLY_SYNC_ID }
    setup({ overrides: { getQueue: async () => queueSnapshot({ jobs: [job] }) } })
    await text(FIRST)
    expect(await screen.findByText(/^Waiting to be transcribed again/)).toBeTruthy()
    await userEvent.hover(screen.getByText(FIRST))
    expect(screen.getByRole('button', { name: 'Copy' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
    await userEvent.dblClick(screen.getByText(FIRST))
    expect(screen.queryByRole('textbox', { name: 'Paragraph text' })).toBeNull()
    await userEvent.click(screen.getAllByRole('button', { name: 'More' })[0])
    expect((await screen.findByRole('menuitem', { name: /Transcribe again/ })).getAttribute('aria-disabled')).toBe('true')
  })
  test('a recording waiting while the queue is paused resumes it from its status, and More removes its job', async () => {
    const job = { ...QUEUE_JOB, kind: 'transcribe_again' as const, transcript_id: WEEKLY_SYNC_ID }
    const startQueue = vi.fn(async () => queueSnapshot({ jobs: [job] }))
    setup({ overrides: { getQueue: async () => queueSnapshot({ paused: true, jobs: [job] }), startQueue } })
    await text(FIRST)
    expect(await screen.findByText('Waiting to be transcribed again, transcription paused')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Resume' }))
    await waitFor(() => expect(startQueue).toHaveBeenCalledOnce())
    await userEvent.click(screen.getAllByRole('button', { name: 'More' })[0])
    expect((await screen.findAllByRole('menuitem')).map(item => item.textContent?.trim()).slice(0, 2)).toEqual(['Transcription settings', 'Remove from queue'])
    await userEvent.click(screen.getByRole('menuitem', { name: 'Remove from queue' }))
    expect(await screen.findByRole('alertdialog', { name: /^Remove ".*" from the queue\?$/ })).toBeTruthy()
  })
  test('a failed job leaves the text editable and the recording keeps its one job', async () => {
    const job = { ...QUEUE_JOB, kind: 'transcribe_again' as const, transcript_id: WEEKLY_SYNC_ID, status: 'failed' as const }
    setup({ overrides: { getQueue: async () => queueSnapshot({ jobs: [job] }) } })
    await text(FIRST)
    expect(await screen.findByText('Transcription failed')).toBeTruthy()
    expect(within(screen.getByRole('status')).getByRole('button', { name: 'Retry' })).toBeTruthy()
    await userEvent.dblClick(screen.getByText(FIRST))
    expect(await screen.findByRole('textbox', { name: 'Paragraph text' })).toBeTruthy()
    await userEvent.keyboard('{Escape}')
    await userEvent.click(screen.getAllByRole('button', { name: 'More' })[0])
    expect((await screen.findByRole('menuitem', { name: /Transcribe again/ })).getAttribute('aria-disabled')).toBe('true')
  })
  test('a recording transcribed again shows the new text as it comes, in place of the current version', async () => {
    const job = { ...QUEUE_JOB, kind: 'transcribe_again' as const, transcript_id: WEEKLY_SYNC_ID, status: 'running' as const }
    const Synced = ({ children }: { children: ReactNode }) => {
      useQueueEventsSync()
      return children
    }
    const { client } = setup({}, WEEKLY_SYNC_ID, panel => <Synced>{panel}</Synced>)
    await text(FIRST)
    client.playEvents({
      steps: [
        { afterMs: 0, event: queueSnapshot({ running_job_id: job.id, step: 'Transcribing audio…', jobs: [job] }) },
        {
          afterMs: 0,
          event: { type: 'text_fragments', owner: { job_id: job.id }, at: 0, reset: true, fragments: [{ start: 0.4, end: 24.3, text: 'Brand new words here.' }] },
        },
      ],
    })
    await waitFor(() => expect(document.body.textContent).toContain('Brand new words here.'), { timeout: 3000 })
    // The current version is not shown meanwhile.
    expect(screen.queryByText(FIRST)).toBeNull()
    expect(screen.queryByText('Transcribing again…')).toBeNull()
    expect(screen.getByText('Transcribing…')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Speaker not known yet' })).toBeTruthy()
  })

  test('a recording whose speakers are identified keeps its text, its step over it', async () => {
    const job = { ...QUEUE_JOB, kind: 'identify_speakers' as const, transcript_id: WEEKLY_SYNC_ID, status: 'running' as const }
    setup({ overrides: { getQueue: async () => queueSnapshot({ running_job_id: job.id, step: 'Aligning words…', jobs: [job] }) } })
    await text(FIRST)
    expect(await screen.findByText('Aligning words…')).toBeTruthy()
  })
})
