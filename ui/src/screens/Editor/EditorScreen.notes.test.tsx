import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Editor } from '@tiptap/core'
import type { JSONContent } from '@tiptap/react'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { ApiProvider } from '../../api/ApiProvider'
import { ApiError } from '../../api/client'
import { DESIGN_REVIEW_ID, SPEAKER_IDS, WEEKLY_SYNC_ID } from '../../api/fixtures/data'
import { createFixtureClient, type FixtureOptions } from '../../api/fixtures/fixture-client'
import { dismissAllToasts } from '../../components/Toast/toast-store'
import { OverlayProvider } from '../../OverlayProvider'
import type { Playback, PlaybackState } from '../../media/playback'
import { createMockElectronAPI } from '../../platform/electron-api-mock'
import type { ElectronSettings } from '../../platform/electron-api'
import { settingsStore } from '../../platform/settings'
import { runBeforeClose } from '../../platform/before-close'
import { announceMentionChange } from '../../api/note-mentions'
import unknownSpeakerSvg from '../../assets/icons/speaker-unknown.svg?raw'
import { EditorScreen } from './EditorScreen'
import * as stories from './EditorScreen.notes.stories'

afterEach(() => {
  dismissAllToasts()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function atWidth(width: number) {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width)
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
}

// A player standing where a test puts it, with no audio element behind it.
function fakePlayback(at: Partial<PlaybackState> = {}) {
  const listeners = new Set<() => void>()
  let state: PlaybackState = { currentTime: 0, duration: 53, paused: true, rate: 1, volume: 1, status: 'ready', ...at }
  const playback: Playback = {
    getState: () => state,
    subscribe: listener => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    load: () => {},
    reload: () => {},
    toggle: () => {},
    seek: vi.fn(),
    setRate: () => {},
    setVolume: () => {},
  }
  const set = (next: Partial<PlaybackState>) => act(() => {
    state = { ...state, ...next }
    listeners.forEach(listener => listener())
  })
  return { playback, set }
}

async function open(id = WEEKLY_SYNC_ID, options: FixtureOptions = {}, { width = 1200, playback, settings }: { width?: number; playback?: Playback; settings?: Partial<ElectronSettings> } = {}) {
  atWidth(width)
  const client = createFixtureClient(options)
  const electron = createMockElectronAPI({ openLink: vi.fn(async () => true) })
  if (settings) await electron.writeSettings({ ...(await electron.readSettings()), ...settings })
  window.electronAPI = electron
  render(
    <ApiProvider client={client}>
      <OverlayProvider><EditorScreen initialSelectedId={id} playback={playback} /></OverlayProvider>
    </ApiProvider>,
  )
  if (settings?.notesInCentre) return { client, electron }
  await within(center()).findByRole('heading', { level: 1 })
  return { client, electron }
}

const pathsOf = (svg: Element | null) => [...(svg?.querySelectorAll('path') ?? [])].map(path => path.getAttribute('d'))

const center = () => screen.getByRole('main', { name: 'Transcript' })
const inspector = () => screen.getByRole('region', { name: 'Inspector' })
const tab = (name: string) => within(inspector()).getByRole('tab', { name })
const editorIn = async (root: HTMLElement) => {
  const box = await within(root).findByRole('textbox', { name: 'Notes' })
  return (box as HTMLElement & { editor: Editor }).editor
}
const openNotes = async () => {
  await userEvent.click(tab('Notes'))
  return editorIn(inspector())
}
const text = (value: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: value }] }] })

describe('the Notes tab', () => {
  test('is a tab like the others and shows the saved note, rendered', async () => {
    await open()
    expect(tab('Speakers').getAttribute('aria-selected')).toBe('true')
    expect(tab('Notes').getAttribute('aria-disabled')).toBeNull()
    await openNotes()
    expect(within(inspector()).getByRole('heading', { level: 1, name: 'Weekly product sync' })).toBeTruthy()
    expect(within(inspector()).getAllByRole('checkbox')).toHaveLength(2)
  })

  test('a recording without a note opens an empty editor', async () => {
    await open(DESIGN_REVIEW_ID)
    const editor = await openNotes()
    expect(editor.isEmpty).toBe(true)
    expect(within(inspector()).getByRole('button', { name: 'Copy notes' }).hasAttribute('disabled')).toBe(true)
  })

  test('another recording opens on Speakers', async () => {
    await open()
    await openNotes()
    await userEvent.click(within(screen.getByLabelText('Recordings')).getByText('Design review').closest('button')!)
    await waitFor(() => expect(within(center()).getByRole('heading', { level: 1 }).textContent).toBe('Design review'))
    expect(tab('Speakers').getAttribute('aria-selected')).toBe('true')
  })

  test('a note that fails to load says so and Retry asks again', async () => {
    let fail = true
    const { client } = await open(WEEKLY_SYNC_ID, {})
    const real = client.getNote.bind(client)
    vi.spyOn(client, 'getNote').mockImplementation(id => (fail ? Promise.reject(new ApiError(500, 'Server error 500')) : real(id)))
    await userEvent.click(within(screen.getByLabelText('Recordings')).getByText('Design review').closest('button')!)
    await waitFor(() => expect(within(center()).getByRole('heading', { level: 1 }).textContent).toBe('Design review'))
    await userEvent.click(tab('Notes'))
    expect(await within(inspector()).findByText('Could not load the notes')).toBeTruthy()
    fail = false
    await userEvent.click(within(inspector()).getByRole('button', { name: 'Retry' }))
    expect(await within(inspector()).findByRole('textbox', { name: 'Notes' })).toBeTruthy()
  })
})

describe('saving', () => {
  test('about a second after typing stops', async () => {
    const { client } = await open(DESIGN_REVIEW_ID)
    const save = vi.spyOn(client, 'saveNote')
    const editor = await openNotes()
    vi.useFakeTimers({ shouldAdvanceTime: true })
    act(() => { editor.commands.insertContent('Decisions') })
    await act(() => vi.advanceTimersByTimeAsync(500))
    act(() => { editor.commands.insertContent(' made') })
    await act(() => vi.advanceTimersByTimeAsync(900))
    expect(save).not.toHaveBeenCalled()
    await act(() => vi.advanceTimersByTimeAsync(200))
    expect(save).toHaveBeenCalledTimes(1)
    expect((await client.getNote(DESIGN_REVIEW_ID)).content).toEqual(text('Decisions made'))
  })

  test('at once when another recording opens, and the note is there when it comes back', async () => {
    const { client } = await open(DESIGN_REVIEW_ID)
    const editor = await openNotes()
    act(() => { editor.commands.insertContent('Before leaving') })
    await userEvent.click(within(screen.getByLabelText('Recordings')).getByText('Weekly product sync').closest('button')!)
    await waitFor(async () => expect((await client.getNote(DESIGN_REVIEW_ID)).content).toEqual(text('Before leaving')))
    await userEvent.click(within(screen.getByLabelText('Recordings')).getByText('Design review').closest('button')!)
    await waitFor(() => expect(within(center()).getByRole('heading', { level: 1 }).textContent).toBe('Design review'))
    expect((await openNotes()).getText()).toBe('Before leaving')
  })

  test('before the window closes', async () => {
    const { client } = await open(DESIGN_REVIEW_ID)
    const editor = await openNotes()
    act(() => { editor.commands.insertContent('Last words') })
    await act(() => runBeforeClose())
    expect((await client.getNote(DESIGN_REVIEW_ID)).content).toEqual(text('Last words'))
  })

  test('an emptied note is deleted', async () => {
    const { client } = await open()
    const editor = await openNotes()
    act(() => { editor.commands.clearContent(true) })
    await act(() => runBeforeClose())
    expect((await client.getNote(WEEKLY_SYNC_ID)).content).toBeNull()
  })

  test('a failure says so once and keeps the text, which is saved on the next try', async () => {
    let fail = true
    const { client } = await open(DESIGN_REVIEW_ID)
    const real = client.saveNote.bind(client)
    vi.spyOn(client, 'saveNote').mockImplementation((id, doc, version) => (fail ? Promise.reject(new ApiError(0, 'Failed to fetch')) : real(id, doc, version)))
    const editor = await openNotes()
    act(() => { editor.commands.insertContent('Keep me') })
    await act(() => runBeforeClose())
    expect(await screen.findByText('Failed to save notes: the backend is not reachable')).toBeTruthy()
    expect(editor.getText()).toBe('Keep me')
    await act(() => runBeforeClose())
    expect(screen.getAllByText(/Failed to save notes/)).toHaveLength(1)
    fail = false
    await act(() => runBeforeClose())
    expect((await client.getNote(DESIGN_REVIEW_ID)).content).toEqual(text('Keep me'))
  })
})

describe('the note in the centre, the transcript in the right panel', () => {
  const SWAP = 'Swap transcript and notes'
  const swap = async () => {
    await openNotes()
    await userEvent.click(within(inspector()).getByRole('button', { name: SWAP }))
    return editorIn(center())
  }
  // The header of the transcript, not a heading of the note in its place.
  const transcriptInCentre = (title: string) => waitFor(() => {
    expect(center().querySelector('[data-transcript-scroll]')).not.toBeNull()
    expect(within(center()).getByRole('heading', { level: 1, name: title })).toBeTruthy()
  })
  const GOOD = 'Good. What about the import flow? I saw a couple of complaints about large files.'

  test('they swap places with the text so far, and the right panel opens on Transcript', async () => {
    await open(DESIGN_REVIEW_ID)
    const editor = await openNotes()
    act(() => { editor.commands.insertContent('Not saved yet') })
    await userEvent.click(within(inspector()).getByRole('button', { name: SWAP }))
    const inCentre = await editorIn(center())
    expect(inCentre.getText()).toBe('Not saved yet')
    expect(within(center()).queryByRole('heading', { level: 1, name: 'Design review' })).toBeNull()
    expect(within(center()).getByText('Design review')).toBeTruthy()
    expect(tab('Transcript').getAttribute('aria-selected')).toBe('true')
    expect(within(inspector()).queryByRole('tab', { name: 'Notes' })).toBeNull()
    // The transcript without its header: the title is over the note.
    expect(within(inspector()).queryByRole('heading', { level: 1 })).toBeNull()
    expect(inspector().querySelector('[data-transcript-scroll] [data-segment-start]')).toBeTruthy()
    expect(within(screen.getByRole('region', { name: 'Player' })).getByRole('button', { name: 'Play' })).toBeTruthy()
  })

  test('the swap is a view transition, its two sides named only while it runs', async () => {
    await open()
    let named: string[] = []
    let done = () => {}
    const start = vi.fn((update: () => void) => {
      update()
      named = [...document.querySelectorAll('[data-swapping] [data-swap]')].map(node => (node as HTMLElement).dataset.swap!)
      return { finished: new Promise<void>(resolve => { done = resolve }) }
    })
    Object.defineProperty(document, 'startViewTransition', { value: start, configurable: true })
    try {
      await swap()
      expect(start).toHaveBeenCalledOnce()
      expect(named.sort()).toEqual(['notes', 'transcript'])
      await act(async () => done())
      expect(document.querySelector('[data-swapping]')).toBeNull()
    } finally {
      delete (document as { startViewTransition?: unknown }).startViewTransition
    }
  })

  test('the layout is saved, and another recording opens in it, on the tab that was shown', async () => {
    const { electron } = await open()
    await swap()
    await waitFor(async () => expect((await electron.readSettings()).notesInCentre).toBe(true))
    await userEvent.click(within(screen.getByLabelText('Recordings')).getByText('Design review').closest('button')!)
    await waitFor(() => expect(within(center()).getAllByText('Design review').length).toBeGreaterThan(0))
    await editorIn(center())
    expect(tab('Transcript').getAttribute('aria-selected')).toBe('true')
    await userEvent.click(tab('Speakers'))
    await userEvent.click(within(screen.getByLabelText('Recordings')).getByText('Weekly product sync').closest('button')!)
    await waitFor(() => expect(within(center()).getAllByText('Weekly product sync').length).toBeGreaterThan(0))
    expect(tab('Speakers').getAttribute('aria-selected')).toBe('true')
  })

  // Reset preferences writes the defaults while the window is open.
  test('Reset preferences after a swap puts the transcript back in the centre', async () => {
    const { electron } = await open()
    await swap()
    await waitFor(async () => expect((await electron.readSettings()).notesInCentre).toBe(true))
    await act(() => settingsStore().patch({ notesInCentre: false }))
    await transcriptInCentre('Weekly product sync')
    expect(within(inspector()).getByRole('tab', { name: 'Notes' })).toBeTruthy()
  })

  test('a saved layout holds at start', async () => {
    await open(WEEKLY_SYNC_ID, {}, { settings: { notesInCentre: true } })
    await editorIn(center())
    expect(center().querySelector('[data-transcript-scroll]')).toBeNull()
    expect(tab('Speakers').getAttribute('aria-selected')).toBe('true')
    expect(within(inspector()).getByRole('tab', { name: 'Transcript' })).toBeTruthy()
  })

  test('Escape swaps them back, typed in or not; the next Escape closes the recording', async () => {
    const { electron } = await open()
    const editor = await swap()
    act(() => { editor.commands.focus() })
    await userEvent.keyboard('{Escape}')
    await transcriptInCentre('Weekly product sync')
    expect(tab('Notes').getAttribute('aria-selected')).toBe('true')
    await waitFor(async () => expect((await electron.readSettings()).notesInCentre).toBe(false))
    await userEvent.click(within(inspector()).getByRole('button', { name: SWAP }))
    await editorIn(center())
    ;(document.activeElement as HTMLElement | null)?.blur()
    await userEvent.keyboard('{Escape}')
    await transcriptInCentre('Weekly product sync')
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(within(center()).queryByRole('heading', { level: 1 })).toBeNull())
  })

  test('the button over the transcript in its tab and the one over the note swap them back', async () => {
    await open()
    await swap()
    await userEvent.click(within(inspector()).getByRole('button', { name: SWAP }))
    await transcriptInCentre('Weekly product sync')
    await userEvent.click(within(inspector()).getByRole('button', { name: SWAP }))
    await userEvent.click(await within(center()).findByRole('button', { name: SWAP }))
    await transcriptInCentre('Weekly product sync')
    expect(tab('Notes').getAttribute('aria-selected')).toBe('true')
  })

  test('a swap shows the right panel if it was closed', async () => {
    await open()
    await openNotes()
    const button = within(inspector()).getByRole('button', { name: SWAP })
    await userEvent.click(within(inspector()).getByRole('button', { name: 'Close inspector' }))
    const panel = document.querySelector('section[aria-label="Inspector"]')!
    expect(panel.hasAttribute('inert')).toBe(true)
    fireEvent.click(button)
    await editorIn(center())
    await waitFor(() => expect(panel.hasAttribute('inert')).toBe(false))
    expect(tab('Transcript').getAttribute('aria-selected')).toBe('true')
  })

  test('Quote in the transcript of the right panel goes into the note in the centre', async () => {
    await open()
    const editor = await swap()
    const paragraph = await within(inspector()).findByText(GOOD)
    const range = document.createRange()
    range.setStart(paragraph.firstChild!, 0)
    range.setEnd(paragraph.firstChild!, paragraph.textContent!.length)
    Range.prototype.getClientRects = () => [{ left: 10, top: 100, width: 120, height: 20, right: 130, bottom: 120, x: 10, y: 100, toJSON: () => {} }] as unknown as DOMRectList
    window.getSelection()!.removeAllRanges()
    window.getSelection()!.addRange(range)
    act(() => { fireEvent.mouseUp(document) })
    const bar = await screen.findByRole('toolbar', { name: 'Selected text' })
    await userEvent.click(within(bar).getByRole('button', { name: 'Quote' }))
    await waitFor(() => expect(JSON.stringify(editor.getJSON())).toContain(GOOD))
    expect(tab('Transcript').getAttribute('aria-selected')).toBe('true')
  })
})

describe('links and copying', () => {
  test('a plain click on a link opens nothing; Ctrl or ⌘ click hands it to the system', async () => {
    const { electron } = await open()
    await openNotes()
    const link = within(inspector()).getByText('support')
    fireEvent.click(link)
    expect(electron.openLink).not.toHaveBeenCalled()
    fireEvent.click(link, { ctrlKey: true })
    fireEvent.click(link, { metaKey: true })
    expect(electron.openLink).toHaveBeenCalledTimes(2)
    expect(electron.openLink).toHaveBeenCalledWith('mailto:support@example.com')
  })

  test('Copy notes puts the note on the clipboard as Markdown and says so, as Copy transcript', async () => {
    const { electron } = await open()
    await openNotes()
    await userEvent.click(within(inspector()).getByRole('button', { name: 'Copy notes' }))
    await waitFor(() => expect(electron.clipboard()).toMatch(/^# Weekly product sync\n\nFriday's release went out \*\*without crashes\*\*\./))
    expect(electron.clipboard()).toContain('- [x] Draft the release notes\n- [ ] Ask support about the import errors')
    expect(electron.clipboard()).toContain('Questions: [support](mailto:support@example.com)')
    expect(await screen.findByText('Copied')).toBeTruthy()
  })

  test('a refused clipboard says Copy failed', async () => {
    const { electron } = await open()
    electron.writeClipboard = vi.fn(async () => { throw new Error('denied') })
    await openNotes()
    await userEvent.click(within(inspector()).getByRole('button', { name: 'Copy notes' }))
    expect(await screen.findByText('Copy failed')).toBeTruthy()
    expect(screen.queryByText('Copied')).toBeNull()
  })
})

describe('deleting a recording with a note', () => {
  test('the dialog says the notes go too, and they do', async () => {
    const { client } = await open()
    await userEvent.click((await screen.findAllByRole('button', { name: 'More' }))[0])
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete recording' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText(/The transcript, its notes and its recording/)).toBeTruthy()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    await expect(client.getNote(WEEKLY_SYNC_ID)).rejects.toMatchObject({ status: 404 })
  })

  test('without a note the dialog does not mention notes', async () => {
    await open(DESIGN_REVIEW_ID)
    await userEvent.click((await screen.findAllByRole('button', { name: 'More' }))[0])
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete recording' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).queryByText(/notes/)).toBeNull()
  })
})

describe('the player time', () => {
  const timeButton = () => within(inspector()).getByRole('button', { name: 'Insert player time' })
  const timecodes = (editor: Editor) => {
    const found: number[] = []
    editor.state.doc.descendants(node => { if (node.type.name === 'timecode') found.push(node.attrs.seconds) })
    return found
  }

  test('the button is only an icon and puts where the player stands in the note as a chip', async () => {
    const { playback, set } = fakePlayback({ currentTime: 754.6 })
    await open(DESIGN_REVIEW_ID, {}, { playback })
    const editor = await openNotes()
    expect(timeButton().textContent!.trim()).toBe('')
    expect(within(within(inspector()).getByRole('toolbar', { name: 'Format' })).getByRole('button', { name: 'Insert player time' })).toBe(timeButton())
    set({ currentTime: 800.2 })
    await userEvent.click(timeButton())
    expect(timecodes(editor)).toEqual([800])
    expect(within(inspector()).getByRole('button', { name: 'Go to 13:20' })).toBeTruthy()
  })

  test('goes where the cursor was in the note, or to the end when it never was there', async () => {
    const { playback } = fakePlayback({ currentTime: 5 })
    await open(DESIGN_REVIEW_ID, {}, { playback })
    const editor = await openNotes()
    act(() => { editor.commands.setContent({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'First' }] }, { type: 'paragraph', content: [{ type: 'text', text: 'Second' }] }] }) })
    await userEvent.click(timeButton())
    expect(editor.getJSON().content?.[1].content?.map(node => node.type)).toEqual(['text', 'timecode', 'text'])
    act(() => { editor.commands.setTextSelection(3) })
    act(() => { editor.commands.focus() })
    act(() => { editor.commands.blur() })
    await userEvent.click(timeButton())
    expect(editor.getJSON().content?.[0].content?.map(node => node.type)).toEqual(['text', 'timecode', 'text'])
  })

  test('is not available until the audio is there', async () => {
    const { playback, set } = fakePlayback({ currentTime: 0, status: 'loading' })
    await open(DESIGN_REVIEW_ID, {}, { playback })
    await openNotes()
    expect(timeButton().hasAttribute('disabled')).toBe(true)
    set({ status: 'error' })
    expect(timeButton().hasAttribute('disabled')).toBe(true)
    set({ status: 'ready' })
    expect(timeButton().hasAttribute('disabled')).toBe(false)
  })

  test('has no shortcut: Ctrl T in the note inserts nothing', async () => {
    const { playback } = fakePlayback({ currentTime: 12 })
    await open(DESIGN_REVIEW_ID, {}, { playback })
    const editor = await openNotes()
    act(() => { editor.commands.focus() })
    await userEvent.keyboard('{Control>}t{/Control}')
    expect(timecodes(editor)).toEqual([])
    expect(timeButton().getAttribute('aria-keyshortcuts')).toBeNull()
  })

  test('after a click on a chip, the next one goes beside it rather than in its place', async () => {
    const { playback, set } = fakePlayback({ currentTime: 75 })
    await open(DESIGN_REVIEW_ID, {}, { playback })
    const editor = await openNotes()
    await userEvent.click(timeButton())
    await userEvent.click(within(inspector()).getByRole('button', { name: 'Go to 01:15' }))
    // A click on the chip in a browser selects it as a whole (ProseMirror's mousedown).
    let chip = 0
    editor.state.doc.descendants((node, pos) => { if (node.type.name === 'timecode') chip = pos })
    act(() => { editor.commands.setNodeSelection(chip) })
    set({ currentTime: 90 })
    await userEvent.click(timeButton())
    expect(timecodes(editor)).toEqual([75, 90])
  })

  test('a click on a chip takes the player there', async () => {
    const { playback } = fakePlayback({ currentTime: 75 })
    await open(DESIGN_REVIEW_ID, {}, { playback })
    await openNotes()
    await userEvent.click(timeButton())
    await userEvent.click(within(inspector()).getByRole('button', { name: 'Go to 01:15' }))
    expect(playback.seek).toHaveBeenCalledExactlyOnceWith(75)
  })
})

describe('Quote', () => {
  const paragraphOf = (text: string) => within(center()).getByText(text)
  // jsdom lays nothing out, and the bar stands over the first line selected.
  const layOutRanges = () => {
    Range.prototype.getClientRects = () => [{ left: 10, top: 100, width: 120, height: 20, right: 130, bottom: 120, x: 10, y: 100, toJSON: () => {} }] as unknown as DOMRectList
  }
  // From the start of one paragraph of the transcript to the end of another, as a drag does.
  const select = async (from: string, to: string) => {
    const first = await within(center()).findByText(from)
    const last = paragraphOf(to)
    const range = document.createRange()
    range.setStart(first.firstChild!, 0)
    range.setEnd(last.firstChild!, last.textContent!.length)
    layOutRanges()
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    act(() => { fireEvent.mouseUp(document) })
    return screen.findByRole('toolbar', { name: 'Selected text' })
  }
  const quote = async (from: string, to: string) => {
    await userEvent.click(within(await select(from, to)).getByRole('button', { name: 'Quote' }))
  }
  const GOOD = 'Good. What about the import flow? I saw a couple of complaints about large files.'
  const THAT_WAS_ME = 'That was me. Files over two hours took a long time to copy before the job even started.'
  // Quotes taken from the transcript: they open with who said it.
  const quotes = (editor: Editor) => ((editor.getJSON() as JSONContent).content ?? []).filter(node => node.type === 'blockquote' && node.content?.[0].content?.[0]?.type === 'mention')
  const quoteHead = (block: JSONContent) => block.content?.[0].content?.map(node => node.type === 'mention' ? node.attrs : node.type === 'timecode' ? node.attrs?.seconds : node.text)

  // Storybook runs a play by itself and shows its failure only in the browser.
  test.each([
    ['QuoteInserted', WEEKLY_SYNC_ID, 2],
    ['QuoteIntoEmptyNote', DESIGN_REVIEW_ID, 1],
  ] as const)('the play of the story %s presses Quote', async (name, id, count) => {
    await open(id)
    layOutRanges()
    const play = stories[name].play as (context: { canvasElement: HTMLElement }) => Promise<void>
    await play({ canvasElement: document.body })
    const editor = await editorIn(inspector())
    await waitFor(() => expect(quotes(editor)).toHaveLength(count))
  })

  test('from the Speakers tab: the Notes tab opens with a quote for each turn, and the note is saved', async () => {
    const { client } = await open()
    const before = (await client.getNote(WEEKLY_SYNC_ID)).content
    expect(tab('Speakers').getAttribute('aria-selected')).toBe('true')
    await quote(GOOD, THAT_WAS_ME)
    await waitFor(() => expect(tab('Notes').getAttribute('aria-selected')).toBe('true'))
    const editor = await editorIn(inspector())
    await waitFor(() => expect(quotes(editor)).toHaveLength(2))
    const [first, second] = quotes(editor)
    expect(quoteHead(first)).toMatchObject([{ id: SPEAKER_IDS.anna, label: 'Anna Petrova', kind: 'speaker' }, ' ', 10])
    expect(first.content?.[1].content?.[0].text).toBe(GOOD)
    expect(quoteHead(second)).toMatchObject([{ id: SPEAKER_IDS.unknown1, label: 'Unknown speaker 1', kind: 'speaker' }, ' ', 16])
    expect(second.content?.[1].content?.[0].text).toBe(THAT_WAS_ME)
    expect(window.getSelection()!.isCollapsed).toBe(true)
    await act(() => runBeforeClose())
    const saved = (await client.getNote(WEEKLY_SYNC_ID)).content as { content: { type: string }[] }
    expect(saved).not.toEqual(before)
    expect(JSON.stringify(saved)).toContain(THAT_WAS_ME)
  })

  test('into a recording without a note: the note is made', async () => {
    const { client } = await open(DESIGN_REVIEW_ID)
    const [firstText] = (await client.getTranscript(DESIGN_REVIEW_ID)).segments
    await quote(firstText.text, firstText.text)
    const editor = await editorIn(inspector())
    await waitFor(() => expect(quotes(editor)).toHaveLength(1))
    await act(() => runBeforeClose())
    expect((await client.getNote(DESIGN_REVIEW_ID)).content).not.toBeNull()
  })

  test('with the Notes tab open: at the cursor of the note', async () => {
    await open()
    const editor = await openNotes()
    act(() => { editor.commands.setContent({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'First' }] }, { type: 'paragraph', content: [{ type: 'text', text: 'Second' }] }] }) })
    act(() => { editor.commands.setTextSelection(6) })
    act(() => { editor.commands.focus() })
    act(() => { editor.commands.blur() })
    // The editor clears the page's selection a frame after it lets the focus go.
    await act(() => new Promise(resolve => requestAnimationFrame(resolve)))
    await quote(GOOD, GOOD)
    await waitFor(() => expect(quotes(editor)).toHaveLength(1))
    expect((editor.getJSON() as JSONContent).content!.map(node => node.type === 'paragraph' ? node.content?.[0]?.text ?? '' : node.type)).toEqual(['First', 'blockquote', '', 'Second'])
  })

  test('a named speaker is a chip with the avatar, one with no name yet a chip with a question mark and the label the transcript shows', async () => {
    await open()
    await quote(GOOD, THAT_WAS_ME)
    await editorIn(inspector())
    await waitFor(() => expect(within(inspector()).getAllByText('Unknown speaker 1').length).toBeGreaterThan(0))
    const mentions = [...inspector().querySelectorAll<HTMLElement>('blockquote [data-mention="speaker"]')]
    expect(mentions).toHaveLength(2)
    expect(mentions[0].textContent).toMatch(/Anna Petrova$/)
    expect(mentions[0].querySelector('[data-initials]')).not.toBeNull()
    expect(mentions[1].textContent!.trim()).toBe('Unknown speaker 1')
    expect(mentions[1].querySelector('[data-initials]')).toBeNull()
    expect(pathsOf(mentions[1].querySelector('svg'))).toEqual(pathsOf(new DOMParser().parseFromString(unknownSpeakerSvg, 'image/svg+xml').querySelector('svg')))
  })

  test('in a narrow window the right panel comes in place of the sidebar', async () => {
    await open(WEEKLY_SYNC_ID, {}, { width: 1000 })
    const slot = document.querySelector('section[aria-label="Inspector"]')!
    expect(slot.hasAttribute('inert')).toBe(true)
    await quote(GOOD, GOOD)
    await waitFor(() => expect(slot.hasAttribute('inert')).toBe(false))
    expect(tab('Notes').getAttribute('aria-selected')).toBe('true')
    const editor = await editorIn(inspector())
    await waitFor(() => expect(quotes(editor)).toHaveLength(1))
  })
})

describe('mentions', () => {
  // As the keyboard types: the @ list follows the text before the cursor.
  const typeIn = (editor: Editor, value: string) => act(() => {
    for (const char of value) {
      const { view } = editor
      const { from, to } = view.state.selection
      view.dispatch(view.state.tr.insertText(char, from, to))
    }
  })
  const list = () => screen.findByRole('listbox', { name: 'Mention' })
  const key = (editor: Editor, name: string) => act(() => {
    editor.view.someProp('handleKeyDown', handle => handle(editor.view, new KeyboardEvent('keydown', { key: name })))
  })
  const mentionsIn = (editor: Editor) => {
    const found: Record<string, unknown>[] = []
    editor.state.doc.descendants(node => { if (node.type.name === 'mention') found.push(node.attrs) })
    return found
  }

  test('@ offers the speakers of this recording, then the others; Enter mentions the first', async () => {
    await open(DESIGN_REVIEW_ID)
    const editor = await openNotes()
    act(() => { editor.commands.focus('end') })
    typeIn(editor, '@')
    const shown = await list()
    const groups = within(shown).getAllByRole('group')
    expect(groups.map(group => group.getAttribute('aria-label'))).toEqual(['In this recording', 'Other speakers'])
    const first = within(groups[0]).getAllByRole('option')[0]
    expect(first.getAttribute('aria-selected')).toBe('true')
    const name = first.querySelector('[class*=label]')!.textContent!
    key(editor, 'Enter')
    await waitFor(() => expect(screen.queryByRole('listbox', { name: 'Mention' })).toBeNull())
    expect(mentionsIn(editor)).toEqual([expect.objectContaining({ kind: 'speaker', label: name })])
    expect(await within(inspector()).findByText(name)).toBeTruthy()
  })

  test('a search finds a speaker by handle; someone not in the base is mentioned as typed', async () => {
    await open(DESIGN_REVIEW_ID)
    const editor = await openNotes()
    act(() => { editor.commands.focus('end') })
    typeIn(editor, '@mark.ellis')
    expect(within(await list()).getAllByRole('option').map(option => option.querySelector('[class*=label]')!.textContent)).toEqual(['Mark Ellis', 'Mention "mark.ellis"'])
    key(editor, 'Escape')
    act(() => { editor.commands.setContent({ type: 'doc', content: [{ type: 'paragraph' }] }) })
    act(() => { editor.commands.focus('end') })
    typeIn(editor, '@Sam from support')
    expect(within(await list()).getAllByRole('option').map(option => option.querySelector('[class*=label]')!.textContent)).toEqual(['Mention "Sam from support"'])
    key(editor, 'Enter')
    expect(mentionsIn(editor)).toEqual([expect.objectContaining({ kind: 'person', id: null, label: 'Sam from support' })])
  })

  test('a merged or deleted speaker: the open note follows and is saved', async () => {
    const { client } = await open(DESIGN_REVIEW_ID)
    const editor = await openNotes()
    act(() => {
      editor.commands.insertContent([
        { type: 'mention', attrs: { kind: 'speaker', id: SPEAKER_IDS.mark, label: 'Mark' } },
        { type: 'text', text: ' and ' },
        { type: 'mention', attrs: { kind: 'speaker', id: SPEAKER_IDS.anna, label: 'Anna' } },
      ])
    })
    act(() => announceMentionChange({ kind: 'merge', from: SPEAKER_IDS.mark, into: SPEAKER_IDS.lena }))
    act(() => announceMentionChange({ kind: 'delete', id: SPEAKER_IDS.anna, name: 'Anna Petrova' }))
    expect(mentionsIn(editor).map(attrs => attrs.id)).toEqual([SPEAKER_IDS.lena])
    expect(await within(inspector()).findByText('Lena Kovacs')).toBeTruthy()
    expect(editor.getText()).toBe('@Mark and Anna Petrova')
    await waitFor(async () => expect(JSON.stringify((await client.getNote(DESIGN_REVIEW_ID)).content)).toContain('Anna Petrova'), { timeout: 3000 })
    expect(JSON.stringify((await client.getNote(DESIGN_REVIEW_ID)).content)).not.toContain(SPEAKER_IDS.anna)
  })
})

describe('a note changed elsewhere', () => {
  const doc = (...texts: string[]) => ({ type: 'doc', content: texts.map(value => ({ type: 'paragraph', content: [{ type: 'text', text: value }] })) })
  const paragraphs = (editor: Editor) => editor.getText({ blockSeparator: '|' })

  test('the open note shows it at once, and nothing is written back', async () => {
    const { client } = await open(DESIGN_REVIEW_ID)
    const editor = await openNotes()
    act(() => { editor.commands.insertContent('Mine') })
    await act(() => runBeforeClose())
    const save = vi.spyOn(client, 'saveNote')
    act(() => { client.writeNoteElsewhere(DESIGN_REVIEW_ID, doc('Mine', 'By the agent')) })
    await waitFor(() => expect(paragraphs(editor)).toBe('Mine|By the agent'))
    await act(() => runBeforeClose())
    expect(save).not.toHaveBeenCalled()
  })

  test('typing not yet saved is kept and saved with it', async () => {
    const { client } = await open(DESIGN_REVIEW_ID)
    const editor = await openNotes()
    act(() => { editor.commands.insertContent('First') })
    await act(() => runBeforeClose())
    act(() => { editor.commands.insertContent(', typed') })
    act(() => { client.writeNoteElsewhere(DESIGN_REVIEW_ID, doc('First', 'By the agent')) })
    await waitFor(() => expect(paragraphs(editor)).toBe('First, typed|By the agent'))
    await act(() => runBeforeClose())
    expect((await client.getNote(DESIGN_REVIEW_ID)).content).toEqual(doc('First, typed', 'By the agent'))
  })

  test('the same paragraph changed on both sides keeps both and says so', async () => {
    const { client } = await open(DESIGN_REVIEW_ID)
    const editor = await openNotes()
    act(() => { editor.commands.insertContent('Draft') })
    await act(() => runBeforeClose())
    act(() => { editor.commands.insertContent(' by me') })
    act(() => { client.writeNoteElsewhere(DESIGN_REVIEW_ID, doc('Draft by the agent')) })
    await waitFor(() => expect(paragraphs(editor)).toBe('Draft by the agent|Draft by me'))
    expect(await screen.findByText('Notes changed elsewhere while you typed: both versions of a paragraph are kept')).toBeTruthy()
    await act(() => runBeforeClose())
    expect((await client.getNote(DESIGN_REVIEW_ID)).content).toEqual(doc('Draft by the agent', 'Draft by me'))
  })

  test('a save refused as stale is merged and saved again, without a failure', async () => {
    const { client } = await open(DESIGN_REVIEW_ID)
    const editor = await openNotes()
    act(() => { editor.commands.insertContent('Mine') })
    await act(() => runBeforeClose())
    const save = vi.spyOn(client, 'saveNote')
    // Not heard yet: the next save is from a version the note no longer has.
    client.writeNoteElsewhere(DESIGN_REVIEW_ID, doc('Mine', 'By the agent'), { unheard: true })
    act(() => { editor.commands.insertContent(', typed') })
    await act(() => runBeforeClose())
    await waitFor(async () => expect((await client.getNote(DESIGN_REVIEW_ID)).content).toEqual(doc('Mine, typed', 'By the agent')))
    await expect(save.mock.results[0].value).rejects.toMatchObject({ status: 409 })
    expect(paragraphs(editor)).toBe('Mine, typed|By the agent')
    expect(screen.queryByText(/Failed to save notes/)).toBeNull()
  })

  test('a recording not open shows the note as it is now when it opens', async () => {
    const { client } = await open()
    await openNotes()
    act(() => { client.writeNoteElsewhere(DESIGN_REVIEW_ID, doc('Written while away')) })
    await userEvent.click(within(screen.getByLabelText('Recordings')).getByText('Design review').closest('button')!)
    await waitFor(() => expect(within(center()).getByRole('heading', { level: 1 }).textContent).toBe('Design review'))
    expect(paragraphs(await openNotes())).toBe('Written while away')
  })

  test('a note it had left is read again when it opens', async () => {
    const { client } = await open(DESIGN_REVIEW_ID)
    const editor = await openNotes()
    act(() => { editor.commands.insertContent('Mine') })
    await userEvent.click(within(screen.getByLabelText('Recordings')).getByText('Weekly product sync').closest('button')!)
    await waitFor(async () => expect((await client.getNote(DESIGN_REVIEW_ID)).content).toEqual(doc('Mine')))
    act(() => { client.writeNoteElsewhere(DESIGN_REVIEW_ID, doc('Mine', 'By the agent')) })
    await userEvent.click(within(screen.getByLabelText('Recordings')).getByText('Design review').closest('button')!)
    await waitFor(() => expect(within(center()).getByRole('heading', { level: 1 }).textContent).toBe('Design review'))
    await waitFor(async () => expect(paragraphs(await openNotes())).toBe('Mine|By the agent'))
  })

  test('back from a lost connection, what changed meanwhile is read', async () => {
    const { client } = await open(DESIGN_REVIEW_ID)
    const editor = await openNotes()
    act(() => { editor.commands.insertContent('Mine') })
    await act(() => runBeforeClose())
    act(() => { client.setConnected(false) })
    client.writeNoteElsewhere(DESIGN_REVIEW_ID, doc('Mine', 'Missed'), { unheard: true })
    act(() => { client.setConnected(true) })
    await waitFor(() => expect(paragraphs(editor)).toBe('Mine|Missed'))
  })
})
