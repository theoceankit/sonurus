import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { ApiProvider } from '../../api/ApiProvider'
import { ApiError } from '../../api/client'
import { DESIGN_REVIEW_ID, QUEUE_JOB, queueSnapshot, SPEAKER_IDS, WEEKLY_SYNC_ID } from '../../api/fixtures/data'
import { effectiveSpeaker } from '../../api/types'
import { dismissAllToasts } from '../../components/Toast/toast-store'
import { createFixtureClient, type FixtureOptions } from '../../api/fixtures/fixture-client'
import { EVENT_SCRIPTS } from '../../api/fixtures/event-scripts'
import { useQueueEventsSync } from '../../api/queries'
import { createMockElectronAPI } from '../../platform/electron-api-mock'
import { OverlayProvider } from '../../OverlayProvider'
import { RecordingProvider, useRecording } from '../../recording/RecordingProvider'
import { resetMemorySettings, settingsStore } from '../../platform/settings'
import { EditorScreen } from './EditorScreen'
import { getTitlebarButton } from '../../test-queries'

afterEach(() => {
  dismissAllToasts()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

// jsdom has no layout: the observer reports the width the test asks for.
function atWidth(width: number) {
  const observers: (() => void)[] = []
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width)
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { observers.push(callback) }
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  return (next: number) => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => next)
    act(() => observers.forEach(notify => notify()))
  }
}

function setup(props = {}, options: FixtureOptions = {}) {
  return render(
    <ApiProvider client={createFixtureClient(options)}>
      <OverlayProvider><EditorScreen {...props} /></OverlayProvider>
    </ApiProvider>,
  )
}

const shown = (label: string) => !screen.getByLabelText(label).hasAttribute('inert')
const sidebarShown = () => shown('Recordings')

test('groups the recordings of the fixtures without a pinned section', async () => {
  setup()
  await screen.findByRole('region', { name: 'This week' })
  expect(screen.queryByRole('region', { name: 'Pinned' })).toBeNull()
  // Today is Monday the 5th and jsdom speaks en-US, whose week starts on Sunday: the 4th and the 5th.
  expect(within(screen.getByRole('region', { name: 'This week' })).getAllByRole('listitem')).toHaveLength(3)
  expect(within(screen.getByRole('region', { name: 'Earlier' })).getAllByRole('listitem')).toHaveLength(13)
})

test('the recordings the backend has pinned show in Pinned, in their order, and nowhere else', async () => {
  setup({}, { pinned: [WEEKLY_SYNC_ID, 2] })
  const pinned = await screen.findByRole('region', { name: 'Pinned' })
  expect(within(pinned).getAllByRole('listitem').map(item => item.textContent)).toEqual([
    expect.stringMatching(/Weekly product sync/), expect.stringMatching(/Design review/)])
  expect(within(screen.getByRole('region', { name: 'This week' })).queryByText(/Design review/)).toBeNull()
})

// By the title's text: getByRole would work out the name of every row, which the
// tests that open one recording after another cannot afford (development.md).
const sidebarRow = (title: RegExp) => within(screen.getByLabelText('Recordings')).getByText(title).closest('button')!
const newDot = (name: RegExp) => within(sidebarRow(name)).queryByRole('img', { name: 'New' })

describe('the dot of a new recording', () => {
  test('shows on a recording not opened yet, not on one with an unnamed speaker', async () => {
    // Not Design review: open at startup, it would lose its dot as soon as it loads.
    setup({ initialSelectedId: WEEKLY_SYNC_ID })
    await screen.findByRole('region', { name: 'This week' })
    expect(newDot(/Design review/)).toBeTruthy()
    expect(newDot(/Weekly product sync/)).toBeNull()
    expect(within(sidebarRow(/Weekly product sync/)).getByText('?')).toBeTruthy()
    expect(newDot(/Call with Mark/)).toBeNull()
  })

  test('goes once the recording has loaded, and stays gone', async () => {
    const client = createFixtureClient()
    const opened = vi.spyOn(client, 'markTranscriptOpened')
    render(
      <ApiProvider client={client}>
        <OverlayProvider><EditorScreen /></OverlayProvider>
      </ApiProvider>,
    )
    await userEvent.click(await waitFor(() => sidebarRow(/Design review/)))
    await waitFor(() => expect(newDot(/Design review/)).toBeNull())
    expect(opened).toHaveBeenCalledWith(DESIGN_REVIEW_ID)
    expect((await client.listTranscripts()).find(t => t.id === DESIGN_REVIEW_ID)?.opened).toBe(true)
    await userEvent.click(sidebarRow(/Call with Mark/))
    await userEvent.click(sidebarRow(/Design review/))
    expect(newDot(/Design review/)).toBeNull()
    expect(opened).toHaveBeenCalledTimes(1)
  })

  test('stays on a recording that fails to load', async () => {
    const markTranscriptOpened = vi.fn(() => Promise.resolve())
    setup({ initialSelectedId: DESIGN_REVIEW_ID }, {
      overrides: { getTranscript: () => Promise.reject(new ApiError(500, 'Server error 500')), markTranscriptOpened },
    })
    expect(await screen.findByText('Could not load this recording')).toBeTruthy()
    expect(newDot(/Design review/)).toBeTruthy()
    expect(markTranscriptOpened).not.toHaveBeenCalled()
  })

  test('a mark that fails shows nothing and is not asked again', async () => {
    const markTranscriptOpened = vi.fn(() => Promise.reject(new ApiError(500, 'Server error 500')))
    setup({ initialSelectedId: DESIGN_REVIEW_ID }, { overrides: { markTranscriptOpened } })
    await screen.findByRole('main', { name: 'Transcript' })
    await waitFor(() => expect(markTranscriptOpened).toHaveBeenCalledTimes(1))
    // The list comes back from the fixtures still not opened.
    await waitFor(() => expect(newDot(/Design review/)).toBeTruthy())
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(markTranscriptOpened).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('speakers across the panels', () => {
  const unknownInRow = () => within(sidebarRow(/Weekly product sync/)).queryByText('?')

  test('the unknown avatar goes when the last voice has a name, and Undo brings it back', async () => {
    setup({ initialSelectedId: WEEKLY_SYNC_ID })
    const inspector = within(await screen.findByRole('region', { name: 'Inspector' }))
    await userEvent.click(await inspector.findByRole('button', { name: /Mark Ellis.*\d+%/ }))
    await userEvent.click(inspector.getByRole('button', { name: 'Assign' }))
    await waitFor(() => expect(unknownInRow()).toBeNull())
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(unknownInRow()).toBeTruthy())
    expect(await inspector.findByText('1 of 1')).toBeTruthy()
  })

  test('Show all speakers on a turn: a new speaker, then Undo removes them', async () => {
    const client = createFixtureClient()
    render(
      <ApiProvider client={client}>
        <OverlayProvider><EditorScreen initialSelectedId={WEEKLY_SYNC_ID} /></OverlayProvider>
      </ApiProvider>,
    )
    const transcript = within(await screen.findByRole('main', { name: 'Transcript' }))
    await userEvent.click((await transcript.findAllByRole('button', { name: 'Mark Ellis' }))[0])
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Change speaker' })).getByText('Show all speakers'))
    // Inside the dialog: a role query over the whole Editor costs a quarter of a second.
    const picker = within(await screen.findByRole('dialog'))
    await userEvent.type(await picker.findByRole('searchbox'), 'Olivia Brown')
    await userEvent.click(await picker.findByRole('button', { name: /Olivia Brown/ }))
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Create and assign' }))
    expect(await screen.findByText('Assigned to Olivia Brown')).toBeTruthy()
    const created = (await client.listSpeakers()).find(s => s.name === 'Olivia Brown')!
    const { segments } = await client.getTranscript(WEEKLY_SYNC_ID)
    expect(segments.filter(s => effectiveSpeaker(s) === created.id).map(s => s.start)).toEqual([5, 8])

    await userEvent.click(screen.getByText('Undo'))
    await waitFor(async () => expect((await client.listSpeakers()).some(s => s.id === created.id)).toBe(false))
    const after = (await client.getTranscript(WEEKLY_SYNC_ID)).segments
    expect(after.filter(s => [5, 8].includes(s.start)).map(effectiveSpeaker)).toEqual([SPEAKER_IDS.mark, SPEAKER_IDS.mark])
  })

  test('Undo still works after another recording was opened', async () => {
    setup({ initialSelectedId: WEEKLY_SYNC_ID })
    const inspector = within(await screen.findByRole('region', { name: 'Inspector' }))
    await userEvent.click(await inspector.findByRole('button', { name: /Mark Ellis.*\d+%/ }))
    await userEvent.click(inspector.getByRole('button', { name: 'Assign' }))
    await waitFor(() => expect(unknownInRow()).toBeNull())
    const undo = await screen.findByRole('button', { name: 'Undo' })
    await userEvent.click(screen.getByRole('button', { name: /Call with Mark/ }))
    await userEvent.click(undo)
    await waitFor(() => expect(unknownInRow()).toBeTruthy())
  })
})

test('a click selects a recording', async () => {
  setup()
  const row = await screen.findByRole('button', { name: /Call with Mark/ })
  await userEvent.click(row)
  expect(row.getAttribute('aria-current')).toBe('true')
})

test('the list is empty while loading', () => {
  setup({}, { scenario: 'loading' })
  expect(screen.queryByText('No recordings yet')).toBeNull()
  expect(screen.queryByRole('region', { name: 'This week' })).toBeNull()
})

test('an empty list says so', async () => {
  setup({}, { scenario: 'empty' })
  expect(await screen.findByText('No recordings yet')).toBeTruthy()
})

test('Retry asks again after an error', async () => {
  const listTranscripts = vi.fn()
    .mockRejectedValueOnce(new Error('down'))
    .mockResolvedValue([])
  setup({}, { overrides: { listTranscripts } })
  await userEvent.click(await screen.findByRole('button', { name: 'Retry' }))
  expect(await screen.findByText('No recordings yet')).toBeTruthy()
  expect(listTranscripts).toHaveBeenCalledTimes(2)
})

test('a wide window shows both side panels', async () => {
  atWidth(1200)
  setup()
  await screen.findByRole('region', { name: 'This week' })
  expect(sidebarShown()).toBe(true)
  expect(shown('Inspector')).toBe(true)
  expect(screen.queryByRole('button', { name: 'Show inspector' })).toBeNull()
})

test('a narrow window hides the inspector, its button opens it instead of the sidebar', async () => {
  atWidth(900)
  setup()
  await userEvent.click(await screen.findByRole('button', { name: 'Show inspector' }))
  expect(shown('Inspector')).toBe(true)
  expect(sidebarShown()).toBe(false)
  await userEvent.click(screen.getByRole('button', { name: 'Toggle sidebar' }))
  expect(sidebarShown()).toBe(true)
  expect(shown('Inspector')).toBe(false)
})

describe('focus on the inspector buttons', () => {
  // jsdom does not work out :focus-visible: here every focus counts as from the keyboard.
  const fromKeyboard = () => {
    const matches = Element.prototype.matches
    vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, selector: string) {
      return selector === ':focus-visible' || matches.call(this, selector)
    })
  }

  test('from the keyboard it goes to the button that brings the inspector back', async () => {
    atWidth(1200)
    setup()
    fromKeyboard()
    await screen.findByRole('region', { name: 'This week' })
    screen.getByRole('button', { name: 'Close inspector' }).focus()
    await userEvent.keyboard('{Enter}')
    expect(shown('Inspector')).toBe(false)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Show inspector' }))
    await userEvent.keyboard('{Enter}')
    expect(shown('Inspector')).toBe(true)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close inspector' }))
  })

  test('it waits for the opening panel, which takes no focus on the first frame of its move', async () => {
    atWidth(1200)
    setup()
    fromKeyboard()
    await screen.findByRole('region', { name: 'This week' })
    screen.getByRole('button', { name: 'Close inspector' }).focus()
    await userEvent.keyboard('{Enter}')
    // As visibility: hidden does, the first try on Close inspector is refused.
    const focus = HTMLElement.prototype.focus
    let refused = false
    vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement, options?: FocusOptions) {
      if (!refused && this.getAttribute('aria-label') === 'Close inspector') { refused = true; return }
      focus.call(this, options)
    })
    await userEvent.keyboard('{Enter}')
    expect(refused).toBe(true)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close inspector' })))
  })

  test('a click leaves focus alone', async () => {
    atWidth(1200)
    setup()
    await screen.findByRole('region', { name: 'This week' })
    await userEvent.click(screen.getByRole('button', { name: 'Close inspector' }))
    expect(shown('Inspector')).toBe(false)
    expect(document.activeElement).not.toBe(screen.getByRole('button', { name: 'Show inspector' }))
  })
})

test('resizing the window changes what fits', async () => {
  const resize = atWidth(1200)
  setup()
  await waitFor(() => expect(shown('Inspector')).toBe(true))
  resize(1111)
  expect(shown('Inspector')).toBe(false)
  resize(1112)
  expect(shown('Inspector')).toBe(true)
})

test('Toggle sidebar closes and opens the sidebar', async () => {
  atWidth(1200)
  setup()
  const toggle = screen.getByRole('button', { name: 'Toggle sidebar' })
  await userEvent.click(toggle)
  expect(sidebarShown()).toBe(false)
  await userEvent.click(toggle)
  expect(sidebarShown()).toBe(true)
})

test('the panels show what they are given', () => {
  setup({ transcript: 'T', inspector: 'I', player: 'P' })
  expect(screen.getByRole('main', { name: 'Transcript' }).textContent).toBe('T')
  expect(screen.getByRole('region', { name: 'Player' }).textContent).toBe('P')
})

describe('deleting the open recording', () => {
  const askToDelete = async () => {
    await userEvent.click((await screen.findAllByRole('button', { name: 'More' }))[0])
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete recording' }))
    return screen.findByRole('alertdialog')
  }
  const open = async (options: FixtureOptions = {}) => {
    atWidth(1200)
    setup({ initialSelectedId: WEEKLY_SYNC_ID }, options)
    await screen.findByRole('heading', { level: 1 })
  }
  const panel = () => screen.getByRole('main', { name: 'Transcript' })

  test('asks first, with the name of the recording', async () => {
    await open()
    const title = screen.getByRole('heading', { level: 1 }).textContent!
    const dialog = await askToDelete()
    expect(within(dialog).getByText(`Delete "${title}"?`)).toBeTruthy()
    const body = within(dialog).getByText(/cannot be undone/)
    expect(body.querySelector('br')).toBeTruthy()
    expect(dialog.querySelectorAll('[data-modal-header] svg')).toHaveLength(1)
  })

  test('Cancel leaves everything as it was', async () => {
    await open()
    const dialog = await askToDelete()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(within(panel()).getByRole('heading', { level: 1 })).toBeTruthy()
  })

  test('Delete opens the recording opened before, takes it off the list and says so', async () => {
    await open()
    await userEvent.click(sidebarRow(/Design review/))
    await waitFor(() => expect(within(panel()).getByRole('heading', { level: 1 }).textContent).toBe('Design review'))
    const dialog = await askToDelete()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
    // Not the newest one left, which is Interview: onboarding feedback.
    await waitFor(() => expect(within(panel()).getByRole('heading', { level: 1 }).textContent).toBe('Weekly product sync'))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(within(screen.getByLabelText('Recordings')).queryByText('Design review')).toBeNull()
    expect(await screen.findByText('Deleted "Design review".')).toBeTruthy()
  })

  test('a failure says so and the recording stays open', async () => {
    await open({ overrides: { deleteTranscripts: () => Promise.reject(new ApiError(500, 'Server error 500')) } })
    const dialog = await askToDelete()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
    expect(await screen.findByText('Could not delete: Server error 500')).toBeTruthy()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(within(panel()).getByRole('heading', { level: 1 })).toBeTruthy()
  })
})

describe('the menu of a recording in the sidebar', () => {
  const menuOf = async (name: RegExp) => {
    fireEvent.contextMenu(await waitFor(() => sidebarRow(name)))
    return screen.findByRole('menu')
  }
  const choose = async (name: RegExp, item: string) => userEvent.click(within(await menuOf(name)).getByRole('menuitem', { name: item }))
  const panelTitle = () => within(screen.getByRole('main', { name: 'Transcript' })).getByRole('heading', { level: 1 }).textContent
  const open = async (options: FixtureOptions = {}) => {
    atWidth(1200)
    setup({ initialSelectedId: WEEKLY_SYNC_ID }, options)
    await screen.findByRole('heading', { level: 1 })
  }

  test('has Rename, Mark as unread, Pin, Transcribe again and Delete recording, and a right click opens nothing', async () => {
    await open()
    const menu = await menuOf(/Call with Mark/)
    expect(within(menu).getAllByRole('menuitem').map(item => item.textContent!.trim())).toEqual(['Rename', 'Mark as unread', 'Pin', 'Transcribe again', 'Delete recording'])
    expect(within(menu).getAllByRole('separator')).toHaveLength(2)
    expect(within(menu).getByRole('menuitem', { name: 'Pin' }).getAttribute('aria-disabled')).toBeNull()
    expect(panelTitle()).toBe('Weekly product sync')
  })

  const pinnedTitles = () => within(screen.getByRole('region', { name: 'Pinned' })).getAllByRole('listitem').map(item => item.textContent)

  test('Pin puts the recording on top of Pinned at once; Unpin takes it back to its section', async () => {
    const client = createFixtureClient({ pinned: [WEEKLY_SYNC_ID] })
    const setPinned = vi.spyOn(client, 'setTranscriptsPinned')
    atWidth(1200)
    render(<ApiProvider client={client}><OverlayProvider><EditorScreen initialSelectedId={WEEKLY_SYNC_ID} /></OverlayProvider></ApiProvider>)
    await screen.findByRole('heading', { level: 1 })
    await choose(/Call with Mark/, 'Pin')
    await waitFor(() => expect(pinnedTitles()).toEqual([expect.stringMatching(/Call with Mark/), expect.stringMatching(/Weekly product sync/)]))
    expect(setPinned).toHaveBeenCalledWith([4], true)
    await choose(/Call with Mark/, 'Unpin')
    await waitFor(() => expect(pinnedTitles()).toEqual([expect.stringMatching(/Weekly product sync/)]))
    expect(setPinned).toHaveBeenLastCalledWith([4], false)
    expect(within(screen.getByRole('region', { name: 'Earlier' })).getByText(/Call with Mark/)).toBeTruthy()
  })

  test('a failed pin puts the list back as it was and says so', async () => {
    await open({ overrides: { setTranscriptsPinned: () => Promise.reject(new ApiError(500, 'Server error 500')) } })
    await choose(/Call with Mark/, 'Pin')
    expect(await screen.findByText('Could not pin: Server error 500')).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Pinned' })).toBeNull()
  })

  test('Pin and Unpin in the header of the open recording', async () => {
    await open()
    const header = () => screen.getByRole('main', { name: 'Transcript' })
    await userEvent.click(within(header()).getAllByRole('button', { name: 'Pin' })[0])
    await waitFor(() => expect(pinnedTitles()).toEqual([expect.stringMatching(/Weekly product sync/)]))
    const unpin = within(header()).getAllByRole('button', { name: 'Unpin' })[0]
    expect(unpin.getAttribute('aria-pressed')).toBe('true')
    await userEvent.click(unpin)
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Pinned' })).toBeNull())
  })

  test('a row dragged in Pinned sends the new order and shows it at once', async () => {
    const client = createFixtureClient({ pinned: [WEEKLY_SYNC_ID, 4, 5] })
    const reorder = vi.spyOn(client, 'reorderPinned')
    atWidth(1200)
    render(<ApiProvider client={client}><OverlayProvider><EditorScreen initialSelectedId={WEEKLY_SYNC_ID} /></OverlayProvider></ApiProvider>)
    await screen.findByRole('heading', { level: 1 })
    sidebarRow(/Customer call/).focus()
    await userEvent.keyboard('{Alt>}{ArrowUp}{/Alt}')
    await waitFor(() => expect(pinnedTitles()).toEqual([
      expect.stringMatching(/Weekly product sync/), expect.stringMatching(/Customer call/), expect.stringMatching(/Call with Mark/)]))
    expect(reorder).toHaveBeenCalledWith([WEEKLY_SYNC_ID, 5, 4])
  })

  test('a refused order puts Pinned back as it was and says so', async () => {
    await open({ pinned: [WEEKLY_SYNC_ID, 4], overrides: { reorderPinned: () => Promise.reject(new ApiError(409, 'The pinned recordings changed: read them again', 'pin_order_stale')) } })
    sidebarRow(/Call with Mark/).focus()
    await userEvent.keyboard('{Alt>}{ArrowUp}{/Alt}')
    expect(await screen.findByText('Could not move: The pinned recordings changed: read them again')).toBeTruthy()
    expect(pinnedTitles()).toEqual([expect.stringMatching(/Weekly product sync/), expect.stringMatching(/Call with Mark/)])
  })

  test('a recording not opened yet offers Mark as read, which takes the dot away', async () => {
    const client = createFixtureClient()
    const opened = vi.spyOn(client, 'setTranscriptsOpened')
    atWidth(1200)
    render(<ApiProvider client={client}><OverlayProvider><EditorScreen initialSelectedId={WEEKLY_SYNC_ID} /></OverlayProvider></ApiProvider>)
    await screen.findByRole('heading', { level: 1 })
    await choose(/Design review/, 'Mark as read')
    await waitFor(() => expect(newDot(/Design review/)).toBeNull())
    expect(opened).toHaveBeenCalledWith([DESIGN_REVIEW_ID], true)
    expect(panelTitle()).toBe('Weekly product sync')
  })

  test('Mark as unread brings the dot back, also on the open recording until it opens again', async () => {
    const client = createFixtureClient()
    const unopened = vi.spyOn(client, 'setTranscriptsOpened')
    atWidth(1200)
    render(<ApiProvider client={client}><OverlayProvider><EditorScreen initialSelectedId={WEEKLY_SYNC_ID} /></OverlayProvider></ApiProvider>)
    await screen.findByRole('heading', { level: 1 })
    await choose(/Weekly product sync/, 'Mark as unread')
    await waitFor(() => expect(newDot(/Weekly product sync/)).toBeTruthy())
    expect(unopened).toHaveBeenCalledWith([WEEKLY_SYNC_ID], false)
    // The list is read again and the open recording is not marked opened by itself.
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(newDot(/Weekly product sync/)).toBeTruthy()
    await userEvent.click(sidebarRow(/Call with Mark/))
    await userEvent.click(sidebarRow(/Weekly product sync/))
    await waitFor(() => expect(newDot(/Weekly product sync/)).toBeNull())
  })

  test('a failed mark puts the dot back as it was and says so', async () => {
    await open({ overrides: { setTranscriptsOpened: () => Promise.reject(new ApiError(500, 'Server error 500')) } })
    await choose(/Call with Mark/, 'Mark as unread')
    expect(await screen.findByText('Could not mark as unread: Server error 500')).toBeTruthy()
    expect(newDot(/Call with Mark/)).toBeNull()
  })

  test('Rename puts a field in the row; Enter saves, and the open recording shows the new title', async () => {
    await open()
    await choose(/Weekly product sync/, 'Rename')
    const field = await screen.findByRole('textbox', { name: 'Recording title' })
    await waitFor(() => expect(document.activeElement).toBe(field))
    await userEvent.keyboard('  Weekly sync  {Enter}')
    await waitFor(() => expect(sidebarRow(/^Weekly sync/)).toBeTruthy())
    expect(screen.queryByRole('textbox', { name: 'Recording title' })).toBeNull()
    await waitFor(() => expect(panelTitle()).toBe('Weekly sync'))
  })

  test('Rename of another recording leaves the open one; Escape and a blank title change nothing', async () => {
    const updateTranscriptTitle = vi.fn(() => Promise.resolve())
    await open({ overrides: { updateTranscriptTitle } })
    await choose(/Call with Mark/, 'Rename')
    await screen.findByRole('textbox', { name: 'Recording title' })
    await userEvent.keyboard('Other{Escape}')
    await choose(/Call with Mark/, 'Rename')
    await screen.findByRole('textbox', { name: 'Recording title' })
    await userEvent.keyboard('{Backspace}   {Enter}')
    expect(updateTranscriptTitle).not.toHaveBeenCalled()
    expect(sidebarRow(/Call with Mark/)).toBeTruthy()
    expect(panelTitle()).toBe('Weekly product sync')
  })

  test('a failed rename says so and the title goes back', async () => {
    await open({ overrides: { updateTranscriptTitle: () => Promise.reject(new ApiError(500, 'Server error 500')) } })
    await choose(/Call with Mark/, 'Rename')
    await screen.findByRole('textbox', { name: 'Recording title' })
    await userEvent.keyboard('Renamed{Enter}')
    expect(await screen.findByText('Failed to rename: Server error 500')).toBeTruthy()
    await waitFor(() => expect(sidebarRow(/Call with Mark/)).toBeTruthy())
  })

  // Only Weekly product sync and Design review have details in the fixtures.
  test('Delete recording of another recording asks first and leaves the open one', async () => {
    await open()
    await choose(/Design review/, 'Delete recording')
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText('Delete "Design review"?')).toBeTruthy()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(within(screen.getByLabelText('Recordings')).queryByText('Design review')).toBeNull())
    expect(panelTitle()).toBe('Weekly product sync')
  })

  test('Delete recording of the open one opens the one opened before', async () => {
    await open()
    await userEvent.click(sidebarRow(/Design review/))
    await waitFor(() => expect(panelTitle()).toBe('Design review'))
    await choose(/Design review/, 'Delete recording')
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(panelTitle()).toBe('Weekly product sync'))
  })
})

// Delete all data in Settings, or a deletion in another window: the list comes back
// without the open recording.
describe('the open recording gone from the list', () => {
  function setupWithQueries(initialSelectedId: number) {
    atWidth(1200)
    const client = createFixtureClient()
    let queries: QueryClient | null = null
    function Grab() {
      queries = useQueryClient()
      return null
    }
    render(
      <ApiProvider client={client}>
        <OverlayProvider><Grab /><EditorScreen initialSelectedId={initialSelectedId} /></OverlayProvider>
      </ApiProvider>,
    )
    // As Delete all data does: everything under transcripts, the open one too.
    const refresh = () => act(async () => { await queries!.invalidateQueries({ queryKey: ['transcripts'] }) })
    return { client, queries: () => queries!, refresh }
  }
  const panel = () => screen.getByRole('main', { name: 'Transcript' })
  const player = () => screen.getByRole('region', { name: 'Player' })

  test('after Delete all data nothing of it is shown and its data leaves the cache', async () => {
    const { client, queries, refresh } = setupWithQueries(WEEKLY_SYNC_ID)
    await within(panel()).findByRole('heading', { level: 1 })
    const speakersTab = () => within(screen.getByRole('region', { name: 'Inspector' })).getByRole('tabpanel')
    await waitFor(() => expect(speakersTab().textContent).not.toBe(''))
    await client.resetData()
    await refresh()
    await waitFor(() => expect(within(panel()).queryByRole('heading', { level: 1 })).toBeNull())
    expect(speakersTab().textContent).toBe('')
    expect(within(player()).getByRole('button', { name: 'Play' }).hasAttribute('disabled')).toBe(true)
    expect(queries().getQueryCache().findAll({ queryKey: ['transcripts', WEEKLY_SYNC_ID] })).toHaveLength(0)
    expect(queries().getQueryCache().findAll({ queryKey: ['waveform', WEEKLY_SYNC_ID] })).toHaveLength(0)
  })

  test('with recordings left, the one opened last of them opens', async () => {
    const { client, refresh } = setupWithQueries(WEEKLY_SYNC_ID)
    await within(panel()).findByRole('heading', { level: 1 })
    await userEvent.click(sidebarRow(/Design review/))
    await waitFor(() => expect(within(panel()).getByRole('heading', { level: 1 }).textContent).toBe('Design review'))
    await client.deleteTranscripts([DESIGN_REVIEW_ID])
    await refresh()
    await waitFor(() => expect(within(panel()).getByRole('heading', { level: 1 }).textContent).toBe('Weekly product sync'))
  })
})

// What rebuilding the old editor took care of by hand: nothing here is rebuilt.
describe('a refresh in the background', () => {
  const JOB_DONE = { ...EVENT_SCRIPTS.transcribing, steps: EVENT_SCRIPTS.transcribing.steps.filter(step => step.event.type === 'job_done').map(step => ({ ...step, afterMs: 0 })) }

  function Synced(props: { initialSelectedId: number }) {
    useQueueEventsSync()
    return <EditorScreen {...props} />
  }

  const open = async () => {
    atWidth(1200)
    const made: HTMLAudioElement[] = []
    const RealAudio = Audio
    vi.stubGlobal('Audio', function FakeAudio() {
      const audio = new RealAudio()
      made.push(audio)
      return audio
    })
    const client = createFixtureClient()
    render(<ApiProvider client={client}><OverlayProvider><Synced initialSelectedId={WEEKLY_SYNC_ID} /></OverlayProvider></ApiProvider>)
    const heading = await screen.findByRole('heading', { level: 1 })
    const review = await screen.findByRole('region', { name: 'Review speakers' })
    const scroll = document.querySelector<HTMLElement>('[data-transcript-scroll]')!
    const row = screen.getAllByRole('button', { name: /^Go to / })[0]
    scroll.scrollTop = 840
    return { client, made, heading, review, scroll, row }
  }

  const expectUntouched = ({ heading, review, scroll, row }: Awaited<ReturnType<typeof open>>) => {
    expect(heading.isConnected).toBe(true)
    expect(review.isConnected).toBe(true)
    expect(row.isConnected).toBe(true)
    expect(scroll.isConnected).toBe(true)
    expect(scroll.scrollTop).toBe(840)
  }

  test('a job done elsewhere keeps the transcript, its scroll, the review and the audio', async () => {
    const view = await open()
    const main = view.made[0]
    const source = vi.spyOn(main, 'src', 'set')
    const load = vi.spyOn(main, 'load')
    const before = screen.getAllByRole('region').length
    await act(async () => { view.client.playEvents(JOB_DONE) })
    await waitFor(() => expect(within(screen.getByLabelText('Recordings')).getByText('Planning call')).toBeTruthy())
    expectUntouched(view)
    expect(source).not.toHaveBeenCalled()
    expect(load).not.toHaveBeenCalled()
    expect(screen.getAllByRole('region').length).toBe(before)
  })

  test('a refresh that fails keeps what is on the screen', async () => {
    const view = await open()
    const failure = new ApiError(0, 'Failed to fetch')
    for (const method of ['listTranscripts', 'getTranscript', 'listSpeakers', 'getSpeakerCandidates'] as const) {
      vi.spyOn(view.client, method).mockRejectedValue(failure)
    }
    await act(async () => { view.client.playEvents(JOB_DONE) })
    await waitFor(() => expect(view.client.getTranscript).toHaveBeenCalled())
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    expectUntouched(view)
    expect(screen.queryByText('Could not load this recording')).toBeNull()
    expect(screen.queryByText('Could not load recordings')).toBeNull()
    expect(screen.queryByText('Could not load the speakers')).toBeNull()
  })
})

describe('moving the panels', () => {
  const panels = () => screen.getByLabelText('Inspector').parentElement!

  test('the button moves them, a resized window does not', async () => {
    const resize = atWidth(1200)
    setup()
    await waitFor(() => expect(shown('Inspector')).toBe(true))
    const moved: boolean[] = []
    const watch = new MutationObserver(() => moved.push(panels().hasAttribute('data-moving')))
    watch.observe(panels(), { attributes: true, attributeFilter: ['data-moving'] })
    resize(1111)
    resize(1200)
    await waitFor(() => expect(shown('Inspector')).toBe(true))
    expect(moved).toEqual([])
    await userEvent.click(screen.getByRole('button', { name: 'Toggle sidebar' }))
    await waitFor(() => expect(moved).toEqual([true, false]))
    watch.disconnect()
  })

  // A build writes 250ms as .25s.
  test('they count as moving for the whole move, whatever unit the build gives it', async () => {
    atWidth(1200)
    setup()
    await waitFor(() => expect(shown('Inspector')).toBe(true))
    panels().style.setProperty('--duration-move', '.25s')
    await userEvent.click(screen.getByRole('button', { name: 'Toggle sidebar' }))
    await act(() => new Promise(resolve => setTimeout(resolve, 100)))
    expect(panels().hasAttribute('data-moving')).toBe(true)
    await waitFor(() => expect(panels().hasAttribute('data-moving')).toBe(false))
  })

  test('a closed panel keeps its column and cannot be reached', async () => {
    atWidth(1200)
    setup()
    await waitFor(() => expect(shown('Inspector')).toBe(true))
    await userEvent.click(screen.getByRole('button', { name: 'Toggle sidebar' }))
    expect(panels().className).toContain('noSidebar')
    expect(screen.getByLabelText('Recordings').hasAttribute('inert')).toBe(true)
    expect(screen.queryByRole('complementary', { name: 'Recordings' })).toBeNull()
  })

  test('with reduced motion nothing moves', async () => {
    const matchMedia = vi.fn(() => ({ matches: true }))
    vi.stubGlobal('matchMedia', matchMedia)
    atWidth(1200)
    setup()
    await waitFor(() => expect(shown('Inspector')).toBe(true))
    await userEvent.click(screen.getByRole('button', { name: 'Toggle sidebar' }))
    expect(panels().hasAttribute('data-moving')).toBe(false)
    vi.unstubAllGlobals()
  })
})


describe('the recording open at startup', () => {
  const heading = () => within(screen.getByRole('main', { name: 'Transcript' })).findByRole('heading', { level: 1 })
  const withRecent = async (recentTranscriptIds: number[]) => {
    const bridge = createMockElectronAPI()
    await bridge.writeSettings({ ...await bridge.readSettings(), recentTranscriptIds })
    vi.stubGlobal('electronAPI', bridge)
    return bridge
  }

  test('is the newest one when none was opened before', async () => {
    setup()
    expect((await heading()).textContent).toBe('Design review')
  })

  test('is the one opened last', async () => {
    await withRecent([WEEKLY_SYNC_ID, DESIGN_REVIEW_ID])
    setup()
    expect((await heading()).textContent).toBe('Weekly product sync')
  })

  test('is the one opened before it when the last one is gone', async () => {
    await withRecent([404, WEEKLY_SYNC_ID, DESIGN_REVIEW_ID])
    setup()
    expect((await heading()).textContent).toBe('Weekly product sync')
  })

  test('the one opened goes first in the settings, and the rest stay', async () => {
    const bridge = await withRecent([WEEKLY_SYNC_ID])
    setup()
    await heading()
    await userEvent.click(sidebarRow(/Design review/))
    await waitFor(async () => expect((await bridge.readSettings()).recentTranscriptIds).toEqual([DESIGN_REVIEW_ID, WEEKLY_SYNC_ID]))
    expect((await bridge.readSettings()).scale).toBe(100)
  })

  test('is none without recordings', async () => {
    await withRecent([WEEKLY_SYNC_ID])
    setup({}, { scenario: 'empty' })
    await screen.findByText('No recordings yet')
    expect(within(screen.getByRole('main', { name: 'Transcript' })).queryByRole('heading', { level: 1 })).toBeNull()
  })
})

describe('closing the open recording with Escape', () => {
  const panel = () => screen.getByRole('main', { name: 'Transcript' })
  const title = () => within(panel()).queryByRole('heading', { level: 1 })?.textContent ?? null
  const emptyShown = () => within(panel()).queryByText(/To make a new transcription/) !== null
  const play = () => within(screen.getByRole('region', { name: 'Player' })).getByRole('button', { name: 'Play' })
  const open = async (options: FixtureOptions = {}) => {
    atWidth(1200)
    const view = setup({ initialSelectedId: WEEKLY_SYNC_ID }, options)
    await within(panel()).findByRole('heading', { level: 1 })
    return view
  }
  const escape = () => userEvent.keyboard('{Escape}')

  test('leaves the empty state, with no row current and the inspector and player empty', async () => {
    await open()
    expect(sidebarRow(/Weekly product sync/).getAttribute('aria-current')).toBe('true')
    await escape()
    await waitFor(() => expect(emptyShown()).toBe(true))
    expect(title()).toBeNull()
    expect(sidebarRow(/Weekly product sync/).getAttribute('aria-current')).toBeNull()
    expect(within(screen.getByRole('region', { name: 'Inspector' })).getByRole('tabpanel').textContent).toBe('')
    expect(play().hasAttribute('disabled')).toBe(true)
  })

  test('with a modifier it closes nothing', async () => {
    await open()
    await userEvent.keyboard('{Shift>}{Escape}{/Shift}{Control>}{Escape}{/Control}')
    expect(title()).toBe('Weekly product sync')
  })

  test('closes from a sidebar row reached from the keyboard, which keeps the focus', async () => {
    await open()
    sidebarRow(/Call with Mark/).focus()
    await escape()
    await waitFor(() => expect(emptyShown()).toBe(true))
    expect(document.activeElement).toBe(sidebarRow(/Call with Mark/))
  })

  // Chromium shows the focus ring on any key, so the row clicked to open the
  // recording would light up as Escape closes it.
  test('the row clicked to open the recording lets go of the focus', async () => {
    await open()
    await userEvent.click(sidebarRow(/Design review/))
    await waitFor(() => expect(title()).toBe('Design review'))
    expect(document.activeElement).toBe(sidebarRow(/Design review/))
    await escape()
    await waitFor(() => expect(emptyShown()).toBe(true))
    expect(document.activeElement).toBe(document.body)
  })

  test('an open menu takes the first Escape, and the next one closes', async () => {
    await open()
    await userEvent.click((await screen.findAllByRole('button', { name: 'More' }))[0])
    await screen.findByRole('menu')
    await escape()
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    expect(title()).toBe('Weekly product sync')
    await escape()
    await waitFor(() => expect(emptyShown()).toBe(true))
  })

  test('an open dialog takes Escape and the recording stays', async () => {
    await open()
    await userEvent.click((await screen.findAllByRole('button', { name: 'More' }))[0])
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete recording' }))
    await screen.findByRole('alertdialog')
    await escape()
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(title()).toBe('Weekly product sync')
  })

  test('Escape in the rename field takes back the rename and the recording stays', async () => {
    const updateTranscriptTitle = vi.fn(() => Promise.resolve())
    await open({ overrides: { updateTranscriptTitle } })
    fireEvent.contextMenu(sidebarRow(/Call with Mark/))
    await userEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Rename' }))
    const field = await screen.findByRole('textbox', { name: 'Recording title' })
    await waitFor(() => expect(document.activeElement).toBe(field))
    await userEvent.keyboard('Other')
    await escape()
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Recording title' })).toBeNull())
    expect(updateTranscriptTitle).not.toHaveBeenCalled()
    expect(title()).toBe('Weekly product sync')
  })

  test('with nothing open, nothing opens by itself: not on a refresh, not after a delete', async () => {
    atWidth(1200)
    const client = createFixtureClient()
    let queries: QueryClient | null = null
    function Grab() {
      queries = useQueryClient()
      return null
    }
    render(<ApiProvider client={client}><OverlayProvider><Grab /><EditorScreen initialSelectedId={WEEKLY_SYNC_ID} /></OverlayProvider></ApiProvider>)
    await within(panel()).findByRole('heading', { level: 1 })
    await escape()
    await waitFor(() => expect(emptyShown()).toBe(true))
    await client.deleteTranscripts([DESIGN_REVIEW_ID])
    await act(async () => { await queries!.invalidateQueries({ queryKey: ['transcripts'] }) })
    await waitFor(() => expect(within(screen.getByLabelText('Recordings')).queryByText('Design review')).toBeNull())
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(emptyShown()).toBe(true)
    expect(title()).toBeNull()
  })

  test('a click opens a recording again, and Escape closes it again', async () => {
    await open()
    await escape()
    await waitFor(() => expect(emptyShown()).toBe(true))
    await userEvent.click(sidebarRow(/Design review/))
    await waitFor(() => expect(title()).toBe('Design review'))
    expect(emptyShown()).toBe(false)
    await escape()
    await waitFor(() => expect(emptyShown()).toBe(true))
  })

  test('the recent ones stay as they were, so the next start opens the closed one', async () => {
    const bridge = createMockElectronAPI()
    await bridge.writeSettings({ ...await bridge.readSettings(), recentTranscriptIds: [WEEKLY_SYNC_ID, DESIGN_REVIEW_ID] })
    vi.stubGlobal('electronAPI', bridge)
    atWidth(1200)
    const view = setup()
    await waitFor(() => expect(title()).toBe('Weekly product sync'))
    await escape()
    await waitFor(() => expect(emptyShown()).toBe(true))
    await new Promise(resolve => setTimeout(resolve, 50))
    expect((await bridge.readSettings()).recentTranscriptIds).toEqual([WEEKLY_SYNC_ID, DESIGN_REVIEW_ID])
    view.unmount()
    setup()
    await waitFor(() => expect(title()).toBe('Weekly product sync'))
  })

  test('a job of the queue in the centre closes too, and the recording under it with it', async () => {
    atWidth(1200)
    const client = createFixtureClient()
    client.playEvents({ steps: [{ afterMs: 0, event: queueSnapshot({ jobs: [{ ...QUEUE_JOB, id: 'q', title: 'Queued call' }] }) }] })
    await vi.waitFor(async () => expect((await client.getQueue()).jobs).toHaveLength(1))
    function Synced() {
      useQueueEventsSync()
      return <EditorScreen initialSelectedId={WEEKLY_SYNC_ID} />
    }
    render(<ApiProvider client={client}><OverlayProvider><Synced /></OverlayProvider></ApiProvider>)
    await within(panel()).findByRole('heading', { level: 1 })
    const queue = await screen.findByRole('region', { name: 'This week' })
    await userEvent.click(within(queue).getByRole('button', { name: /Queued call$/ }))
    await waitFor(() => expect(within(queue).getByRole('button', { name: /Queued call$/ }).getAttribute('aria-current')).toBe('true'))
    await escape()
    await waitFor(() => expect(emptyShown()).toBe(true))
    expect(within(queue).getByRole('button', { name: /Queued call$/ }).getAttribute('aria-current')).toBeNull()
    expect(title()).toBeNull()
  })
})

describe('Back and Forward', () => {
  const panel = () => screen.getByRole('main', { name: 'Transcript' })
  // The recording open, by its current row in the sidebar: not every fixture has a transcript.
  // Polled by waitFor, so found by its attribute: a role query over the whole Editor costs
  // a quarter of a second in jsdom (development.md, Tests of a whole screen).
  const openRow = () => Array.from(screen.getByLabelText('Recordings').querySelectorAll('button[aria-current="true"]'))
    // A recording's row, not a job's: a job's row has buttons of its own at its end.
    .find(row => !row.closest('li')?.querySelector('[data-row-actions]'))
  const title = () => openRow()?.textContent ?? null
  const emptyShown = () => within(panel()).queryByText(/To make a new transcription/) !== null
  const button = (name: 'Back' | 'Forward') => screen.getByLabelText(name, { selector: 'button' }) as HTMLButtonElement
  const go = (name: 'Back' | 'Forward') => userEvent.click(button(name))
  const off = (name: 'Back' | 'Forward') => button(name).getAttribute('aria-disabled') === 'true'
  const opened = async (row: RegExp) => {
    await userEvent.click(sidebarRow(row))
    await waitFor(() => expect(title()).toMatch(row))
  }
  const start = async () => {
    atWidth(1200)
    setup({ initialSelectedId: WEEKLY_SYNC_ID })
    await waitFor(() => expect(title()).toMatch(/Weekly product sync/))
  }

  test('go through the recordings opened, and what was forward goes when another opens', async () => {
    await start()
    expect(off('Back')).toBe(true)
    expect(off('Forward')).toBe(true)
    await opened(/Design review/)
    await opened(/Call with Mark/)
    await go('Back')
    await waitFor(() => expect(title()).toMatch(/Design review/))
    expect(sidebarRow(/Design review/).getAttribute('aria-current')).toBe('true')
    await go('Back')
    await waitFor(() => expect(title()).toMatch(/Weekly product sync/))
    expect(off('Back')).toBe(true)
    await go('Forward')
    await waitFor(() => expect(title()).toMatch(/Design review/))
    expect(off('Forward')).toBe(false)
    await opened(/Customer call, Acme/)
    expect(off('Forward')).toBe(true)
    await go('Back')
    await waitFor(() => expect(title()).toMatch(/Design review/))
  })

  test('the recording open already adds no step, nor does a window opened and closed', async () => {
    await start()
    await opened(/Design review/)
    await userEvent.click(sidebarRow(/Design review/))
    await userEvent.click(getTitlebarButton('Speakers'))
    await screen.findByRole('dialog')
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await go('Back')
    await waitFor(() => expect(title()).toMatch(/Weekly product sync/))
    expect(off('Back')).toBe(true)
  })

  test('Back after Escape opens the closed recording, and Forward closes it again', async () => {
    await start()
    await opened(/Design review/)
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(emptyShown()).toBe(true))
    expect(off('Back')).toBe(false)
    await go('Back')
    await waitFor(() => expect(title()).toMatch(/Design review/))
    await go('Forward')
    await waitFor(() => expect(emptyShown()).toBe(true))
    expect(sidebarRow(/Design review/).getAttribute('aria-current')).toBeNull()
  })

  test('a recording deleted is skipped, and the open one deleted adds no step', async () => {
    atWidth(1200)
    const client = createFixtureClient()
    let queries: QueryClient | null = null
    function Grab() {
      queries = useQueryClient()
      return null
    }
    render(<ApiProvider client={client}><OverlayProvider><Grab /><EditorScreen initialSelectedId={WEEKLY_SYNC_ID} /></OverlayProvider></ApiProvider>)
    await waitFor(() => expect(title()).toMatch(/Weekly product sync/))
    await opened(/Design review/)
    await opened(/Call with Mark/)
    await client.deleteTranscripts([DESIGN_REVIEW_ID])
    await act(async () => { await queries!.invalidateQueries({ queryKey: ['transcripts'] }) })
    await waitFor(() => expect(within(screen.getByLabelText('Recordings')).queryByText('Design review')).toBeNull())
    await go('Back')
    await waitFor(() => expect(title()).toMatch(/Weekly product sync/))
    expect(off('Back')).toBe(true)
    await client.deleteTranscripts([WEEKLY_SYNC_ID])
    await act(async () => { await queries!.invalidateQueries({ queryKey: ['transcripts'] }) })
    await waitFor(() => expect(title()).toMatch(/Call with Mark/))
    expect(off('Back')).toBe(true)
  })

  test('Alt with an arrow and the side buttons of a mouse go back and forward', async () => {
    await start()
    await opened(/Design review/)
    await userEvent.keyboard('{Alt>}{ArrowLeft}{/Alt}')
    await waitFor(() => expect(title()).toMatch(/Weekly product sync/))
    await userEvent.keyboard('{Alt>}{ArrowRight}{/Alt}')
    await waitFor(() => expect(title()).toMatch(/Design review/))
    fireEvent.mouseDown(document.body, { button: 3 })
    fireEvent.mouseUp(document.body, { button: 3 })
    await waitFor(() => expect(title()).toMatch(/Weekly product sync/))
    fireEvent.mouseUp(document.body, { button: 4 })
    await waitFor(() => expect(title()).toMatch(/Design review/))
  })

  test('the keys go nowhere from the rename field or with a menu open', async () => {
    const updateTranscriptTitle = vi.fn(() => Promise.resolve())
    atWidth(1200)
    setup({ initialSelectedId: WEEKLY_SYNC_ID }, { overrides: { updateTranscriptTitle } })
    await waitFor(() => expect(title()).toMatch(/Weekly product sync/))
    await opened(/Design review/)
    await userEvent.click((await screen.findAllByRole('button', { name: 'More' }))[0])
    await screen.findByRole('menu')
    await userEvent.keyboard('{Alt>}{ArrowLeft}{/Alt}')
    fireEvent.mouseUp(document.body, { button: 3 })
    expect(title()).toMatch(/Design review/)
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    fireEvent.contextMenu(sidebarRow(/Call with Mark/))
    await userEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Rename' }))
    const field = await screen.findByRole('textbox', { name: 'Recording title' })
    await waitFor(() => expect(document.activeElement).toBe(field))
    await userEvent.keyboard('{Alt>}{ArrowLeft}{/Alt}')
    expect(title()).toMatch(/Design review/)
    expect(screen.getByRole('textbox', { name: 'Recording title' })).toBe(field)
  })

  test('a job of the queue is no step: Back gives back the recording under it', async () => {
    atWidth(1200)
    const client = createFixtureClient()
    client.playEvents({ steps: [{ afterMs: 0, event: queueSnapshot({ jobs: [{ ...QUEUE_JOB, id: 'q', title: 'Queued call' }] }) }] })
    await vi.waitFor(async () => expect((await client.getQueue()).jobs).toHaveLength(1))
    function Synced() {
      useQueueEventsSync()
      return <EditorScreen initialSelectedId={WEEKLY_SYNC_ID} />
    }
    render(<ApiProvider client={client}><OverlayProvider><Synced /></OverlayProvider></ApiProvider>)
    await waitFor(() => expect(title()).toMatch(/Weekly product sync/))
    const queue = await screen.findByRole('region', { name: 'This week' })
    await userEvent.click(within(queue).getByRole('button', { name: /Queued call$/ }))
    await waitFor(() => expect(title()).toBeNull())
    expect(off('Back')).toBe(false)
    await go('Back')
    await waitFor(() => expect(title()).toMatch(/Weekly product sync/))
    expect(off('Back')).toBe(true)
  })
})

describe('a job of a new file picked in the queue', () => {
  const title = () => within(screen.getByRole('main', { name: 'Transcript' })).queryByRole('heading', { level: 1 })?.textContent ?? null
  type Done = { jobId: string; transcriptId: number } | null
  async function start() {
    atWidth(1200)
    const client = createFixtureClient()
    client.playEvents({ steps: [{ afterMs: 0, event: queueSnapshot({ jobs: [{ ...QUEUE_JOB, id: 'q', title: 'Queued call' }] }) }] })
    await vi.waitFor(async () => expect((await client.getQueue()).jobs).toHaveLength(1))
    const onFollow = vi.fn()
    function Synced({ jobDone }: { jobDone: Done }) {
      useQueueEventsSync()
      return <EditorScreen initialSelectedId={WEEKLY_SYNC_ID} jobDone={jobDone} onFollow={onFollow} />
    }
    const view = render(<ApiProvider client={client}><OverlayProvider><Synced jobDone={null} /></OverlayProvider></ApiProvider>)
    const rerender = (jobDone: Done) => view.rerender(<ApiProvider client={client}><OverlayProvider><Synced jobDone={jobDone} /></OverlayProvider></ApiProvider>)
    await waitFor(() => expect(title()).toMatch(/Weekly product sync/))
    const queue = await screen.findByRole('region', { name: 'This week' })
    await userEvent.click(within(queue).getByRole('button', { name: /Queued call$/ }))
    await waitFor(() => expect(title()).toBe('Queued call'))
    return { onFollow, rerender }
  }

  test('opens its transcript once the job is done, and the window says it follows the job until then', async () => {
    const { onFollow, rerender } = await start()
    await waitFor(() => expect(onFollow).toHaveBeenLastCalledWith('q'))
    rerender({ jobId: 'q', transcriptId: DESIGN_REVIEW_ID })
    await waitFor(() => expect(title()).toMatch(/Design review/))
    await waitFor(() => expect(onFollow).toHaveBeenLastCalledWith(null))
  })

  test('a job done after the user went elsewhere opens nothing', async () => {
    const { onFollow, rerender } = await start()
    await userEvent.click(screen.getByRole('button', { name: /^Weekly product sync/ }))
    await waitFor(() => expect(title()).toBe('Weekly product sync'))
    await waitFor(() => expect(onFollow).toHaveBeenLastCalledWith(null))
    rerender({ jobId: 'q', transcriptId: DESIGN_REVIEW_ID })
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(title()).toBe('Weekly product sync')
  })
})

describe('a recording with a job in the queue', () => {
  test('stands in the recording\'s place, as a job, and its row opens the recording', async () => {
    const job = { ...QUEUE_JOB, id: 'again', title: 'Design review', kind: 'transcribe_again' as const, transcript_id: DESIGN_REVIEW_ID }
    setup({ initialSelectedId: WEEKLY_SYNC_ID }, { overrides: { getQueue: async () => queueSnapshot({ jobs: [job] }) } })
    const list = screen.getByLabelText('Recordings')
    const row = await within(list).findByRole('button', { name: 'Waiting Design review' })
    // One row for it, the job's: the recording's own row is not there meanwhile.
    expect(within(list).getAllByRole('button', { name: /Design review/ })).toEqual([row])
    // Selected among jobs only: not now, with a recording open.
    expect(row.getAttribute('aria-pressed')).toBe('false')
    await userEvent.click(row)
    const panel = screen.getByRole('main', { name: 'Transcript' })
    expect(await within(panel).findByRole('heading', { level: 1, name: 'Design review' })).toBeTruthy()
    expect(within(panel).getByText(/^Waiting to be transcribed again/)).toBeTruthy()
    await waitFor(() => expect(row.getAttribute('aria-current')).toBe('true'))
  })

})

describe('the page of a live recording', () => {
  const REQUEST = { mic: true, micDeviceId: null, system: false, systemSourceId: null, title: 'Standup', model: null, language: null }
  let control: ReturnType<typeof useRecording>
  function Probe() {
    control = useRecording()
    return null
  }
  function Synced({ jobDone }: { jobDone: { jobId: string; transcriptId: number } | null }) {
    useQueueEventsSync()
    return <EditorScreen initialSelectedId={WEEKLY_SYNC_ID} jobDone={jobDone} />
  }
  async function start() {
    resetMemorySettings()
    await settingsStore().patch({ liveTranscription: true, liveTranscriptionModel: 'small' })
    const client = createFixtureClient()
    const view = render(
      <ApiProvider client={client}>
        <OverlayProvider><RecordingProvider><Probe /><Synced jobDone={null} /></RecordingProvider></OverlayProvider>
      </ApiProvider>,
    )
    await screen.findByRole('heading', { level: 1, name: 'Weekly product sync' })
    act(() => control.start(REQUEST))
    const panel = screen.getByRole('main', { name: 'Transcript' })
    await within(panel).findByRole('heading', { level: 1, name: 'Standup' })
    const rerender = (jobDone: { jobId: string; transcriptId: number } | null) => view.rerender(
      <ApiProvider client={client}>
        <OverlayProvider><RecordingProvider><Probe /><Synced jobDone={jobDone} /></RecordingProvider></OverlayProvider>
      </ApiProvider>,
    )
    return { client, panel, rerender }
  }
  const row = () => within(screen.getByRole('region', { name: 'Recording' })).getByRole('button', { name: 'Recording Standup' })

  afterEach(() => vi.useRealTimers())

  test('Start opens it, and its text comes in as the light pass makes it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { panel } = await start()
    expect(within(panel).getByText('Recording')).toBeTruthy()
    expect(row().getAttribute('aria-current')).toBe('true')
    await act(async () => { await vi.advanceTimersByTimeAsync(2500) })
    await waitFor(() => expect(within(panel).getAllByRole('button', { name: 'Speaker not known yet' }).length).toBe(1))
  })

  test('closed, its row in the sidebar and its time in the title bar open it again', async () => {
    const { panel } = await start()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(within(panel).queryByRole('heading', { level: 1, name: 'Standup' })).toBeNull())
    expect(row().getAttribute('aria-current')).toBeNull()
    await userEvent.click(row())
    await within(panel).findByRole('heading', { level: 1, name: 'Standup' })
    await userEvent.click(screen.getByRole('button', { name: /^Weekly product sync/ }))
    await waitFor(() => expect(within(panel).queryByRole('heading', { level: 1, name: 'Standup' })).toBeNull())
    await userEvent.click(screen.getByRole('button', { name: /^Recording \d+:\d\d$/ }))
    await within(panel).findByRole('heading', { level: 1, name: 'Standup' })
  })

  test('Show recording in the menu of its row opens it again', async () => {
    const { panel } = await start()
    await userEvent.click(screen.getByRole('button', { name: /^Weekly product sync/ }))
    await waitFor(() => expect(within(panel).queryByRole('heading', { level: 1, name: 'Standup' })).toBeNull())
    fireEvent.contextMenu(row())
    await userEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Show recording' }))
    await within(panel).findByRole('heading', { level: 1, name: 'Standup' })
    expect(row().getAttribute('aria-current')).toBe('true')
  })

  test('stopped, it is the job in the queue, then its transcript once the job is done', async () => {
    const { panel, rerender } = await start()
    const jobId = control.jobId!
    act(() => control.stop())
    await within(panel).findByText('Waiting in the queue')
    expect(within(panel).getByRole('heading', { level: 1, name: 'Standup' })).toBeTruthy()
    rerender({ jobId, transcriptId: DESIGN_REVIEW_ID })
    await within(panel).findByRole('heading', { level: 1, name: 'Design review' })
  })

  test('a job done after the user went elsewhere opens nothing', async () => {
    const { panel, rerender } = await start()
    const jobId = control.jobId!
    await userEvent.click(screen.getByRole('button', { name: /^Weekly product sync/ }))
    await within(panel).findByRole('heading', { level: 1, name: 'Weekly product sync' })
    act(() => control.stop())
    await waitFor(() => expect(control.phase).toBe('idle'))
    rerender({ jobId, transcriptId: DESIGN_REVIEW_ID })
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(within(panel).getByRole('heading', { level: 1, name: 'Weekly product sync' })).toBeTruthy()
  })
})

describe('several recordings selected in the sidebar', () => {
  const ctrl = navigator.platform.match(/mac/i) ? 'Meta' : 'Control'
  const panelTitle = () => within(screen.getByRole('main', { name: 'Transcript' })).queryByRole('heading', { level: 1 })?.textContent ?? null
  const pressed = () => within(screen.getByLabelText('Recordings')).queryAllByRole('button', { pressed: true }).map(row => row.querySelector('span:nth-child(2)')!.textContent)
  const open = async (options: FixtureOptions = {}) => {
    atWidth(1200)
    const user = userEvent.setup()
    setup({ initialSelectedId: WEEKLY_SYNC_ID }, options)
    await waitFor(() => expect(panelTitle()).toBe('Weekly product sync'))
    return user
  }
  const ctrlClick = async (user: ReturnType<typeof userEvent.setup>, ...names: RegExp[]) => {
    await user.keyboard(`{${ctrl}>}`)
    for (const name of names) await user.click(sidebarRow(name))
    await user.keyboard(`{/${ctrl}}`)
  }
  const menuOf = async (name: RegExp) => {
    fireEvent.contextMenu(sidebarRow(name))
    return screen.findByRole('menu')
  }

  // Recordings listed without speakers, with speech or without.
  const listedWithoutSpeakers = (ids: number[], silent: number[] = []): FixtureOptions => {
    const base = createFixtureClient()
    return { overrides: { listTranscripts: async () => (await base.listTranscripts()).map(item => (
      ids.includes(item.id) ? { ...item, diarized: false, has_speech: !silent.includes(item.id), speakers: [] } : item)) } }
  }

  test('Transcribe again for several asks once and queues them together, in the order of the list', async () => {
    const client = createFixtureClient()
    const many = vi.spyOn(client, 'transcribeAgainMany')
    const one = vi.spyOn(client, 'transcribeAgain')
    atWidth(1200)
    const user = userEvent.setup()
    render(<ApiProvider client={client}><OverlayProvider><EditorScreen initialSelectedId={WEEKLY_SYNC_ID} /></OverlayProvider></ApiProvider>)
    await waitFor(() => expect(panelTitle()).toBe('Weekly product sync'))
    await ctrlClick(user, /Design review/)
    await user.click(within(await menuOf(/Design review/)).getByRole('menuitem', { name: 'Transcribe again' }))
    const dialog = await screen.findByRole('dialog', { name: 'Transcribe 2 recordings again' })
    expect(within(dialog).getByText(/replace the text and speakers of these recordings/)).toBeTruthy()
    const confirm = within(dialog).getByRole('button', { name: 'Transcribe again' })
    await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false))
    await user.click(confirm)
    await waitFor(() => expect(many).toHaveBeenCalledOnce())
    expect(many.mock.calls[0][0]).toEqual([DESIGN_REVIEW_ID, WEEKLY_SYNC_ID])
    expect(one).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  test('a refusal of one keeps the dialog open with what it says, and nothing is queued', async () => {
    const transcribeAgainMany = vi.fn(async () => { throw new ApiError(400, 'The audio of "Design review" could not be found.', 'audio_not_found') })
    const user = await open({ overrides: { transcribeAgainMany } })
    await ctrlClick(user, /Design review/)
    await user.click(within(await menuOf(/Design review/)).getByRole('menuitem', { name: 'Transcribe again' }))
    const dialog = await screen.findByRole('dialog', { name: 'Transcribe 2 recordings again' })
    const confirm = within(dialog).getByRole('button', { name: 'Transcribe again' })
    await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false))
    await user.click(confirm)
    expect(await within(dialog).findByText(/The audio of "Design review" could not be found/)).toBeTruthy()
    expect(screen.getByRole('dialog', { name: 'Transcribe 2 recordings again' })).toBeTruthy()
  })

  test('Pin for several pins them all in the order of the list; Unpin when all are pinned', async () => {
    const user = await open({ pinned: [4] })
    await ctrlClick(user, /Call with Mark/, /Customer call/)
    await user.click(within(await menuOf(/Customer call/)).getByRole('menuitem', { name: 'Pin' }))
    const pinned = () => within(screen.getByRole('region', { name: 'Pinned' })).getAllByRole('listitem').map(item => item.textContent)
    await waitFor(() => expect(pinned()).toEqual([
      expect.stringMatching(/Weekly product sync/), expect.stringMatching(/Customer call/), expect.stringMatching(/Call with Mark/)]))
    await user.click(within(await menuOf(/Customer call/)).getByRole('menuitem', { name: 'Unpin' }))
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Pinned' })).toBeNull())
  })

  test('Identify speakers is there when none of them has speakers and all have speech', async () => {
    const user = await open(listedWithoutSpeakers([4, 5, 6], [6]))
    await ctrlClick(user, /Call with Mark/, /Customer call/)
    const names = async (row: RegExp) => within(await menuOf(row)).getAllByRole('menuitem').map(item => item.textContent!.trim())
    expect(await names(/Call with Mark/)).toEqual(['Rename', 'Mark as unread', 'Pin', 'Transcribe again', 'Delete 3 recordings'])
    await user.keyboard('{Escape}')
    await ctrlClick(user, /Weekly product sync/)
    expect(await names(/Call with Mark/)).toEqual(['Rename', 'Mark as unread', 'Pin', 'Transcribe again', 'Identify speakers', 'Delete 2 recordings'])
    await user.keyboard('{Escape}')
    // Without speech, nobody to find.
    fireEvent.contextMenu(sidebarRow(/Silent test recording/))
    expect(within(await screen.findByRole('menu')).queryByRole('menuitem', { name: 'Identify speakers' })).toBeNull()
  })

  test('Identify speakers queues them together', async () => {
    const identifySpeakersMany = vi.fn(async () => [])
    const user = await open({ ...listedWithoutSpeakers([4, 5]), overrides: { ...listedWithoutSpeakers([4, 5]).overrides, identifySpeakersMany } })
    await ctrlClick(user, /Call with Mark/, /Customer call/, /Weekly product sync/)
    await user.click(within(await menuOf(/Call with Mark/)).getByRole('menuitem', { name: 'Identify speakers' }))
    await waitFor(() => expect(identifySpeakersMany).toHaveBeenCalledExactlyOnceWith([4, 5]))
  })

  test('Identify speakers without the diarization model sends nothing and says so', async () => {
    const identifySpeakers = vi.fn()
    const options = listedWithoutSpeakers([4])
    const user = await open({ ...options, brokenInstall: true, overrides: { ...options.overrides, identifySpeakers } })
    await user.click(within(await menuOf(/Call with Mark/)).getByRole('menuitem', { name: 'Identify speakers' }))
    expect(await screen.findByText('Identify speakers: The diarization model is missing. Reinstall Sonorus.')).toBeTruthy()
    expect(identifySpeakers).not.toHaveBeenCalled()
  })

  test('Ctrl or Cmd with a click adds rows and leaves the open recording in the editor', async () => {
    const user = await open()
    await ctrlClick(user, /Call with Mark/, /Customer call/)
    expect(pressed()).toEqual(['Weekly product sync', 'Call with Mark', 'Customer call, Acme'])
    expect(panelTitle()).toBe('Weekly product sync')
  })

  test('the menu of the selection counts them, and Rename is for one only', async () => {
    const user = await open()
    await ctrlClick(user, /Call with Mark/)
    const menu = await menuOf(/Call with Mark/)
    const items = within(menu).getAllByRole('menuitem')
    expect(items.map(item => item.textContent!.trim())).toEqual(['Rename', 'Mark as unread', 'Pin', 'Transcribe again', 'Delete 2 recordings'])
    expect(items[0].getAttribute('aria-disabled')).toBe('true')
  })

  test('with one new among them, Mark as read marks all of them in one request', async () => {
    const client = createFixtureClient()
    const marked = vi.spyOn(client, 'setTranscriptsOpened')
    atWidth(1200)
    const user = userEvent.setup()
    render(<ApiProvider client={client}><OverlayProvider><EditorScreen initialSelectedId={WEEKLY_SYNC_ID} /></OverlayProvider></ApiProvider>)
    await waitFor(() => expect(panelTitle()).toBe('Weekly product sync'))
    await ctrlClick(user, /Weekly product sync/, /Interview/, /Call with Mark/)
    await user.click(within(await menuOf(/Interview/)).getByRole('menuitem', { name: 'Mark as read' }))
    await waitFor(() => expect(newDot(/Interview/)).toBeNull())
    expect(marked).toHaveBeenCalledExactlyOnceWith([3, 4], true)
  })

  test('Delete asks once with how many, deletes them together and leaves the open one', async () => {
    const user = await open()
    await ctrlClick(user, /Weekly product sync/, /Call with Mark/, /Customer call/)
    await user.click(within(await menuOf(/Customer call/)).getByRole('menuitem', { name: 'Delete 2 recordings' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByRole('heading').textContent).toBe('Delete 2 recordings?')
    expect(within(dialog).queryByRole('list')).toBeNull()
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    expect(await screen.findByText('Deleted 2 recordings.')).toBeTruthy()
    const list = screen.getByLabelText('Recordings')
    expect(within(list).queryByText('Call with Mark')).toBeNull()
    expect(within(list).queryByText('Customer call, Acme')).toBeNull()
    expect(panelTitle()).toBe('Weekly product sync')
    expect(pressed()).toEqual(['Weekly product sync'])
  })

  test('with the open recording among them, the one opened before opens', async () => {
    const user = await open()
    await user.click(sidebarRow(/Design review/))
    await waitFor(() => expect(panelTitle()).toBe('Design review'))
    await ctrlClick(user, /Call with Mark/)
    await user.click(within(await menuOf(/Call with Mark/)).getByRole('menuitem', { name: 'Delete 2 recordings' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(panelTitle()).toBe('Weekly product sync'))
    expect(within(screen.getByLabelText('Recordings')).queryByText('Design review')).toBeNull()
  })

  test('a failed delete says so once and every recording stays', async () => {
    const user = await open({ overrides: { deleteTranscripts: () => Promise.reject(new ApiError(500, 'Server error 500')) } })
    await ctrlClick(user, /Call with Mark/)
    await user.click(within(await menuOf(/Call with Mark/)).getByRole('menuitem', { name: 'Delete 2 recordings' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' }))
    expect(await screen.findByText('Could not delete: Server error 500')).toBeTruthy()
    expect(sidebarRow(/Call with Mark/)).toBeTruthy()
    expect(panelTitle()).toBe('Weekly product sync')
  })

  test('the first Escape clears the selection, the next closes the recording', async () => {
    const user = await open()
    await ctrlClick(user, /Call with Mark/)
    await user.keyboard('{Escape}')
    expect(pressed()).toEqual(['Weekly product sync'])
    expect(panelTitle()).toBe('Weekly product sync')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(panelTitle()).toBeNull())
  })
})

describe('the queue in the title bar', () => {
  const JOBS = [
    { ...QUEUE_JOB, id: 'q1', title: 'Queued call', status: 'running' as const },
    { ...QUEUE_JOB, id: 'q2', title: 'Design sync' },
  ]
  const plate = () => screen.queryByRole('group', { name: 'Queue status' })

  async function setupQueue({ recording = false } = {}) {
    atWidth(1200)
    const client = createFixtureClient()
    client.playEvents({ steps: [{ afterMs: 0, event: queueSnapshot({ jobs: JOBS, running_job_id: 'q1' }) }] })
    await vi.waitFor(async () => expect((await client.getQueue()).jobs).toHaveLength(2))
    function Synced() {
      useQueueEventsSync()
      return <EditorScreen initialSelectedId={WEEKLY_SYNC_ID} />
    }
    const live = { phase: 'live' as const, title: 'Standup', startedAt: Date.now(), jobId: null, live: null }
    render(
      <ApiProvider client={client}>
        <OverlayProvider>
          {recording ? <RecordingProvider initial={live}><Synced /></RecordingProvider> : <Synced />}
        </OverlayProvider>
      </ApiProvider>,
    )
    await screen.findByRole('region', { name: 'This week' })
    return client
  }

  test('shows only while the sidebar is closed', async () => {
    await setupQueue()
    expect(plate()).toBeNull()
    await userEvent.click(getTitlebarButton('Toggle sidebar'))
    const shownPlate = await screen.findByRole('group', { name: 'Queue status' })
    expect(within(shownPlate).getByRole('button', { name: 'Show queue: Transcribing "Queued call", 1 waiting' }).textContent).toBe('Transcribing2')
    await userEvent.click(getTitlebarButton('Toggle sidebar'))
    await waitFor(() => expect(plate()).toBeNull())
  })

  test('the plate opens the sidebar and goes', async () => {
    await setupQueue()
    await userEvent.click(getTitlebarButton('Toggle sidebar'))
    expect(sidebarShown()).toBe(false)
    await userEvent.click(await screen.findByRole('button', { name: /^Show queue/ }))
    expect(sidebarShown()).toBe(true)
    await waitFor(() => expect(plate()).toBeNull())
  })

  test('its button pauses the queue, and then resumes it', async () => {
    await setupQueue()
    await userEvent.click(getTitlebarButton('Toggle sidebar'))
    await userEvent.click(await screen.findByRole('button', { name: 'Pause queue' }))
    const paused = await screen.findByRole('button', { name: /^Show queue: Transcription paused/ })
    expect(paused.textContent).toBe('Transcription paused2')
    await userEvent.click(screen.getByRole('button', { name: 'Resume queue' }))
    await screen.findByRole('button', { name: 'Pause queue' })
  })

  test('gives way to a recording, which holds the queue', async () => {
    await setupQueue({ recording: true })
    await userEvent.click(getTitlebarButton('Toggle sidebar'))
    expect(sidebarShown()).toBe(false)
    expect(screen.getByRole('group', { name: 'Recording' })).toBeTruthy()
    expect(plate()).toBeNull()
  })

  test('from the keyboard the focus goes on to Toggle sidebar', async () => {
    await setupQueue()
    const matches = Element.prototype.matches
    vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, selector: string) {
      return selector === ':focus-visible' || matches.call(this, selector)
    })
    await userEvent.click(getTitlebarButton('Toggle sidebar'))
    ;(await screen.findByRole('button', { name: /^Show queue/ })).focus()
    await userEvent.keyboard('{Enter}')
    expect(sidebarShown()).toBe(true)
    await waitFor(() => expect(document.activeElement).toBe(getTitlebarButton('Toggle sidebar')))
  })
})

describe('jobs of the queue selected in the sidebar', () => {
  const ctrl = navigator.platform.match(/mac/i) ? 'Meta' : 'Control'
  const JOBS = [
    { ...QUEUE_JOB, id: 'q1', title: 'Queued call', status: 'running' as const },
    { ...QUEUE_JOB, id: 'q2', title: 'Design sync' },
    { ...QUEUE_JOB, id: 'q3', title: 'Broken file', status: 'failed' as const },
  ]
  const list = () => screen.getByLabelText('Recordings')
  const pressed = () => within(list()).queryAllByRole('button', { pressed: true }).map(row => row.querySelector('span:nth-child(2)')!.textContent)
  const jobRow = (title: string) => within(list()).getByRole('button', { name: new RegExp(`${title}$`) })
  const panelTitle = () => within(screen.getByRole('main', { name: 'Transcript' })).queryByRole('heading', { level: 1 })?.textContent ?? null

  async function setupJobs() {
    atWidth(1200)
    const client = createFixtureClient()
    client.playEvents({ steps: [{ afterMs: 0, event: queueSnapshot({ jobs: JOBS, running_job_id: 'q1' }) }] })
    await vi.waitFor(async () => expect((await client.getQueue()).jobs).toHaveLength(3))
    function Synced() {
      useQueueEventsSync()
      return <EditorScreen initialSelectedId={WEEKLY_SYNC_ID} />
    }
    render(<ApiProvider client={client}><OverlayProvider><Synced /></OverlayProvider></ApiProvider>)
    await waitFor(() => expect(panelTitle()).toBe('Weekly product sync'))
    await waitFor(() => jobRow('Broken file'))
    return { client, user: userEvent.setup() }
  }

  test('Ctrl or Cmd with a click selects jobs and leaves the centre; Escape clears them first', async () => {
    const { user } = await setupJobs()
    expect(pressed()).toEqual(['Weekly product sync'])
    await user.keyboard(`{${ctrl}>}`)
    await user.click(jobRow('Queued call'))
    await user.click(jobRow('Broken file'))
    await user.keyboard(`{/${ctrl}}`)
    expect(pressed()).toEqual(['Queued call', 'Broken file'])
    expect(panelTitle()).toBe('Weekly product sync')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(pressed()).toEqual(['Weekly product sync']))
    expect(panelTitle()).toBe('Weekly product sync')
  })

  test('Shift takes the jobs between, Ctrl+A every job; Ctrl on a recording starts over with recordings', async () => {
    const { user } = await setupJobs()
    await user.keyboard(`{${ctrl}>}`)
    await user.click(jobRow('Queued call'))
    await user.keyboard(`{/${ctrl}}{Shift>}`)
    await user.click(jobRow('Broken file'))
    await user.keyboard('{/Shift}')
    expect(pressed()).toEqual(['Queued call', 'Design sync', 'Broken file'])
    await user.keyboard(`{${ctrl}>}`)
    await user.click(sidebarRow(/Design review/))
    await user.keyboard(`{/${ctrl}}`)
    expect(pressed()).toEqual(['Design review'])
    jobRow('Design sync').focus()
    await user.keyboard(`{${ctrl}>}a{/${ctrl}}`)
    expect(pressed()).toEqual(['Queued call', 'Design sync', 'Broken file'])
  })

  test('Remove N from queue removes the selected jobs in one request and the selection goes with them', async () => {
    const { client, user } = await setupJobs()
    const many = vi.spyOn(client, 'deleteQueueJobs')
    await user.keyboard(`{${ctrl}>}`)
    await user.click(jobRow('Queued call'))
    await user.click(jobRow('Design sync'))
    await user.keyboard(`{/${ctrl}}`)
    fireEvent.contextMenu(jobRow('Design sync'))
    await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Remove 2 from queue' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Remove 2 jobs from the queue?' })
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(within(list()).queryByRole('button', { name: /Design sync$/ })).toBeNull())
    expect(many).toHaveBeenCalledWith(['q1', 'q2'])
    expect(within(list()).queryByRole('button', { name: /Queued call$/ })).toBeNull()
    expect(pressed()).toEqual(['Weekly product sync'])
    expect(panelTitle()).toBe('Weekly product sync')
  })
})

describe('folded sections of the sidebar', () => {
  const header = (title: string) => within(screen.getByLabelText('Recordings')).getByRole('button', { name: new RegExp(`^${title}`) })
  const folded = (title: string) => header(title).getAttribute('aria-expanded') === 'false'
  const saved = () => settingsStore().current()?.collapsedSections
  const openTitle = () => screen.getByLabelText('Recordings').querySelector('button[aria-current="true"][aria-pressed]')?.textContent ?? null

  test('a click on a header folds the section and writes it to the settings; another unfolds it', async () => {
    atWidth(1200)
    setup({ initialSelectedId: WEEKLY_SYNC_ID })
    await screen.findByRole('region', { name: 'Earlier' })
    await userEvent.click(header('Earlier'))
    expect(folded('Earlier')).toBe(true)
    expect(saved()).toEqual(['Earlier'])
    expect(header('Earlier').textContent).toContain('13')
    await userEvent.click(header('Earlier'))
    expect(folded('Earlier')).toBe(false)
    expect(saved()).toEqual([])
  })

  test('the sections folded before start folded', async () => {
    await settingsStore().patch({ collapsedSections: ['Earlier'] })
    atWidth(1200)
    setup({ initialSelectedId: WEEKLY_SYNC_ID })
    await screen.findByRole('region', { name: 'Earlier' })
    expect(folded('Earlier')).toBe(true)
    expect(folded('This week')).toBe(false)
  })

  test('a recording of a folded section opened at start unfolds its section', async () => {
    await settingsStore().patch({ collapsedSections: ['Earlier', 'Pinned'] })
    atWidth(1200)
    setup({ initialSelectedId: 4 })
    await screen.findByRole('region', { name: 'Earlier' })
    await waitFor(() => expect(folded('Earlier')).toBe(false))
    expect(saved()).toEqual(['Pinned'])
  })

  test('Back to a recording of a folded section unfolds it; the section folds again after', async () => {
    atWidth(1200)
    setup({ initialSelectedId: WEEKLY_SYNC_ID })
    await screen.findByRole('region', { name: 'Earlier' })
    await userEvent.click(sidebarRow(/Call with Mark/))
    await waitFor(() => expect(openTitle()).toMatch(/Call with Mark/))
    await userEvent.click(sidebarRow(/Design review/))
    await waitFor(() => expect(openTitle()).toMatch(/Design review/))
    await userEvent.click(header('Earlier'))
    expect(folded('Earlier')).toBe(true)
    await userEvent.click(screen.getByLabelText('Back', { selector: 'button' }))
    await waitFor(() => expect(folded('Earlier')).toBe(false))
    expect(openTitle()).toMatch(/Call with Mark/)
    // The open recording's own section folds, and stays so; the recording stays open.
    await userEvent.click(header('Earlier'))
    expect(folded('Earlier')).toBe(true)
    expect(within(screen.getByRole('main', { name: 'Transcript' })).queryByText(/To make a new transcription/)).toBeNull()
  })
})

describe('the width of the side panels', () => {
  const panels = () => screen.getByLabelText('Recordings').parentElement!
  const widths = () => [panels().style.getPropertyValue('--sidebar-width'), panels().style.getPropertyValue('--inspector-width')]
  const drag = (label: string, travel: number, end: 'up' | 'cancel' = 'up') => {
    HTMLElement.prototype.setPointerCapture = vi.fn()
    const gap = screen.getByRole('separator', { name: label })
    fireEvent.pointerDown(gap, { pointerId: 1, button: 0, clientX: 500 })
    fireEvent.pointerMove(gap, { pointerId: 1, clientX: 500 + travel })
    if (end === 'up') fireEvent.pointerUp(gap, { pointerId: 1, clientX: 500 + travel })
    else fireEvent.pointerCancel(gap, { pointerId: 1 })
  }

  test('the sidebar is dragged wider by its gap and the width is written when the mouse lets go', async () => {
    atWidth(1600)
    setup({ initialSelectedId: WEEKLY_SYNC_ID })
    await screen.findByRole('region', { name: 'Earlier' })
    expect(widths()).toEqual(['300px', '300px'])
    drag('Resize sidebar', 120)
    expect(widths()).toEqual(['420px', '300px'])
    await waitFor(() => expect(settingsStore().current()?.sidebarWidth).toBe(420))
    expect(settingsStore().current()?.inspectorWidth).toBeNull()
  })

  test('a cancelled drag puts the sidebar back and writes nothing', async () => {
    atWidth(1600)
    setup({ initialSelectedId: WEEKLY_SYNC_ID })
    await screen.findByRole('region', { name: 'Earlier' })
    drag('Resize sidebar', 120, 'cancel')
    expect(widths()).toEqual(['300px', '300px'])
    expect(settingsStore().current()?.sidebarWidth).toBeNull()
  })

  test('the sidebar opens at the saved width, and a narrower window takes room from the right panel first', async () => {
    await settingsStore().patch({ sidebarWidth: 420, inspectorWidth: 500 })
    const resize = atWidth(1600)
    setup({ initialSelectedId: WEEKLY_SYNC_ID })
    await screen.findByRole('region', { name: 'Earlier' })
    expect(widths()).toEqual(['420px', '500px'])
    resize(1232)
    expect(widths()).toEqual(['420px', '300px'])
    resize(1200)
    expect(widths()).toEqual(['388px', '300px'])
    resize(1600)
    expect(widths()).toEqual(['420px', '500px'])
  })

  test('a sidebar dragged wider narrows the right panel shown but not the width saved for it', async () => {
    await settingsStore().patch({ inspectorWidth: 500 })
    atWidth(1400)
    setup({ initialSelectedId: WEEKLY_SYNC_ID })
    await screen.findByRole('region', { name: 'Earlier' })
    expect(widths()).toEqual(['300px', '500px'])
    drag('Resize sidebar', 200)
    expect(widths()).toEqual(['500px', '388px'])
    await waitFor(() => expect(settingsStore().current()?.sidebarWidth).toBe(500))
    expect(settingsStore().current()?.inspectorWidth).toBe(500)
  })

  test('the gap of a hidden sidebar does not drag', async () => {
    atWidth(1600)
    setup({ initialSelectedId: WEEKLY_SYNC_ID })
    await screen.findByRole('region', { name: 'Earlier' })
    await userEvent.click(getTitlebarButton('Toggle sidebar'))
    expect(screen.queryByRole('separator', { name: 'Resize sidebar' })).toBeNull()
    expect(screen.getByRole('separator', { name: 'Resize inspector' })).toBeTruthy()
  })
})
