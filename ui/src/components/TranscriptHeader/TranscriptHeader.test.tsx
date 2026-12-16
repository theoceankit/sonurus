import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { OverlayProvider } from '../../OverlayProvider'
import { TranscriptHeader } from './TranscriptHeader'
import headerCss from './TranscriptHeader.module.css?raw'

const setup = (props: Partial<Parameters<typeof TranscriptHeader>[0]> = {}) => {
  const onRename = vi.fn()
  render(<OverlayProvider><TranscriptHeader title="Weekly sync" date="4 Oct 2026, 02:33" language="English" onRename={onRename} onDelete={() => {}} {...props} /></OverlayProvider>)
  return onRename
}
const title = () => screen.getByRole('button', { name: 'Weekly sync' })
const field = () => screen.getByRole('textbox', { name: 'Transcript title' }) as HTMLInputElement

test('shows the title, the date and the language', () => {
  setup()
  expect(screen.getByRole('heading', { name: 'Weekly sync' })).toBeTruthy()
  expect(screen.getByText('4 Oct 2026, 02:33')).toBeTruthy()
  expect(screen.getByText('English')).toBeTruthy()
})

test('the folder is there, and is not there yet', () => {
  setup()
  expect(screen.getByRole('button', { name: 'No folder' }).dataset.notImplemented).toBe('transcript.folder')
})

test('the title shows it can be pressed with a layer, and no tooltip', async () => {
  setup()
  await userEvent.hover(title())
  await new Promise(resolve => setTimeout(resolve, 500))
  expect(screen.queryByRole('tooltip')).toBeNull()
  expect(headerCss).toMatch(/\.titleButton \{\s*composes: reset stateLayer focusRing/)
})

test('leaves out what it does not know', () => {
  setup({ language: undefined })
  expect(screen.queryByText('English')).toBeNull()
})

test.each([false, true])('sticky %s: Pin pins the recording, and shows it is not pinned', async sticky => {
  const onTogglePin = vi.fn()
  setup({ sticky, onTogglePin })
  const pin = screen.getByRole('button', { name: 'Pin' })
  expect(pin.getAttribute('aria-pressed')).toBe('false')
  expect(pin.dataset.notImplemented).toBeUndefined()
  await userEvent.click(pin)
  expect(onTogglePin).toHaveBeenCalledOnce()
})

test.each([false, true])('sticky %s: a pinned recording has Unpin, pressed', async sticky => {
  const onTogglePin = vi.fn()
  setup({ sticky, pinned: true, onTogglePin })
  expect(screen.queryByRole('button', { name: 'Pin' })).toBeNull()
  const unpin = screen.getByRole('button', { name: 'Unpin' })
  expect(unpin.getAttribute('aria-pressed')).toBe('true')
  await userEvent.click(unpin)
  expect(onTogglePin).toHaveBeenCalledOnce()
})

test('without a recording to pin, Pin is disabled', () => {
  setup()
  expect(screen.getByRole('button', { name: 'Pin' }).hasAttribute('disabled')).toBe(true)
})

const exporting = (onExport = vi.fn()) => ({
  choices: { transcript: true, notes: false, speakers: true, speakerLabel: 'name', timestamps: true, highlights: true } as const,
  onChange: vi.fn(),
  onExport,
  hasSpeech: true,
  hasNote: false,
  hasAudio: true,
  onExportAudio: () => {},
})

test.each([false, true])('sticky %s: Export offers the formats, then Options, and a format is saved', async sticky => {
  const onExport = vi.fn()
  setup({ sticky, exporting: exporting(onExport) })
  await userEvent.click(screen.getByRole('button', { name: 'Export' }))
  const sheet = screen.getByRole('dialog', { name: 'Export' })
  expect(within(sheet).getAllByRole('button').map(button => button.textContent)).toEqual(['Plain text.txt', 'Markdown.md', 'JSON.json', 'Audio.mp3', 'Options'])
  await userEvent.click(within(sheet).getByRole('button', { name: 'JSON' }))
  expect(onExport).toHaveBeenCalledExactlyOnceWith('json')
})

test.each([false, true])('sticky %s: Export is off with nothing to export', sticky => {
  setup({ sticky })
  expect((screen.getByRole('button', { name: 'Export' }) as HTMLButtonElement).disabled).toBe(true)
})

test.each([false, true])('sticky %s: More offers to delete the recording', async sticky => {
  const onDelete = vi.fn()
  setup({ sticky, onDelete })
  await userEvent.click(screen.getByRole('button', { name: 'More' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete recording' }))
  expect(onDelete).toHaveBeenCalledOnce()
})

// The header stands at the top of the transcript: its tooltips hang below the buttons.
test.each([false, true])('sticky %s: the tooltips of the buttons show below them', async sticky => {
  setup({ sticky, onCopy: vi.fn(), exporting: exporting(), onTogglePin: vi.fn() })
  for (const name of ['Pin', 'Copy transcript', 'Export', 'More']) {
    fireEvent.pointerMove(screen.getByRole('button', { name }))
    await waitFor(() => expect(screen.getByRole('tooltip').textContent).toBe(name))
    expect(screen.getByRole('tooltip').closest('[data-side]')?.getAttribute('data-side')).toBe('bottom')
  }
})

test('sticky: the title on one line, no date', () => {
  setup({ sticky: true })
  expect(screen.getByText('Weekly sync')).toBeTruthy()
  expect(screen.queryByText('4 Oct 2026, 02:33')).toBeNull()
})

test('a click on the title gives a field with the title selected', async () => {
  setup()
  await userEvent.click(title())
  expect(document.activeElement).toBe(field())
  expect(field().value).toBe('Weekly sync')
  expect([field().selectionStart, field().selectionEnd]).toEqual([0, 11])
})

test('Enter on the title gives the field too', async () => {
  setup()
  title().focus()
  await userEvent.keyboard('{Enter}')
  expect(field()).toBeTruthy()
})

test('Enter reports what was typed, once', async () => {
  const onRename = setup()
  await userEvent.click(title())
  await userEvent.keyboard('Renamed{Enter}')
  expect(onRename).toHaveBeenCalledExactlyOnceWith('Renamed')
  expect(screen.queryByRole('textbox')).toBeNull()
})

test('leaving the field reports too', async () => {
  const onRename = setup()
  await userEvent.click(title())
  await userEvent.keyboard('Renamed')
  await userEvent.click(document.body)
  expect(onRename).toHaveBeenCalledExactlyOnceWith('Renamed')
})

test('Esc changes nothing and does not report through the blur', async () => {
  const onRename = setup()
  await userEvent.click(title())
  await userEvent.keyboard('Renamed{Escape}')
  expect(onRename).not.toHaveBeenCalled()
  expect(title()).toBeTruthy()
})

test('the field stops at the longest title the API takes', async () => {
  setup()
  await userEvent.click(title())
  expect(field().maxLength).toBe(200)
})

test.each([false, true])('sticky %s: Copy transcript sits between Pin and Export and copies', async sticky => {
  const onCopy = vi.fn()
  setup({ sticky, onCopy })
  const names = screen.getAllByRole('button').map(button => button.getAttribute('aria-label')).filter(Boolean)
  expect(names).toEqual(['Pin', 'Copy transcript', 'Export', 'More'])
  await userEvent.click(screen.getByRole('button', { name: 'Copy transcript' }))
  expect(onCopy).toHaveBeenCalledOnce()
})

test.each([false, true])('sticky %s: with nothing to copy, Copy transcript is there but disabled', sticky => {
  setup({ sticky })
  const copy = screen.getByRole('button', { name: 'Copy transcript' }) as HTMLButtonElement
  expect(copy.disabled).toBe(true)
  expect(copy.dataset.notImplemented).toBeUndefined()
})

test.each([false, true])('sticky %s: Pin, Copy transcript, Export and More name themselves in tooltips', async sticky => {
  setup({ sticky, onCopy: () => {}, exporting: exporting(), onTogglePin: () => {} })
  for (const name of ['Pin', 'Copy transcript', 'Export', 'More']) {
    await userEvent.hover(screen.getByRole('button', { name }))
    await waitFor(() => expect(screen.getByRole('tooltip').textContent).toContain(name))
    await userEvent.unhover(screen.getByRole('button', { name }))
  }
})

test.each([false, true])('sticky %s: More offers Transcribe again and Identify speakers', async sticky => {
  const onTranscribeAgain = vi.fn()
  const onIdentifySpeakers = vi.fn()
  setup({ sticky, onTranscribeAgain, onIdentifySpeakers })
  await userEvent.click(screen.getByRole('button', { name: 'More' }))
  expect(screen.getAllByRole('menuitem').map(row => row.textContent?.trim())).toEqual(['Transcribe again', 'Identify speakers', 'Delete recording'])
  await userEvent.click(screen.getByRole('menuitem', { name: 'Transcribe again' }))
  await userEvent.click(screen.getByRole('button', { name: 'More' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Identify speakers' }))
  expect(onTranscribeAgain).toHaveBeenCalledOnce()
  expect(onIdentifySpeakers).toHaveBeenCalledOnce()
})

test('in the queue: neither starts another job', async () => {
  const onTranscribeAgain = vi.fn()
  setup({ onTranscribeAgain, inQueue: true })
  await userEvent.click(screen.getByRole('button', { name: 'More' }))
  const item = screen.getByRole('menuitem', { name: /Transcribe again/ })
  expect(item.getAttribute('aria-disabled')).toBe('true')
  expect(item.textContent).toContain('In the queue')
  await userEvent.click(item)
  expect(onTranscribeAgain).not.toHaveBeenCalled()
})

// ── The calendar event ──────────────────────────────────────────────────────

const EVENT = {
  calendar_id: 'work', calendar_name: 'Work', uid: 'sync', title: 'Weekly product sync',
  start: new Date(2026, 9, 4, 2, 30).toISOString(), end: new Date(2026, 9, 4, 3).toISOString(),
  organizer: null, attendees: [{ name: 'Anna', email: 'anna@example.com' }],
}

test('a linked recording shows its event by the date; a click opens it with Change event and Unlink', async () => {
  const onChangeEvent = vi.fn()
  const onUnlinkEvent = vi.fn()
  setup({ event: EVENT, onLinkEvent: () => {}, onChangeEvent, onUnlinkEvent })
  expect(screen.queryByRole('button', { name: 'Link to event' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Event: Weekly product sync' }))
  const popover = await screen.findByRole('dialog', { name: 'Weekly product sync' })
  expect(within(popover).getByText('Anna')).toBeTruthy()
  fireEvent.click(within(popover).getByRole('button', { name: 'Change event' }))
  expect(onChangeEvent).toHaveBeenCalledOnce()
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Weekly product sync' })).toBeNull())
  fireEvent.click(screen.getByRole('button', { name: 'Event: Weekly product sync' }))
  fireEvent.click(within(await screen.findByRole('dialog', { name: 'Weekly product sync' })).getByRole('button', { name: 'Unlink' }))
  expect(onUnlinkEvent).toHaveBeenCalledOnce()
})

test('a recording without an event offers Link to event', () => {
  const onLinkEvent = vi.fn()
  setup({ event: null, onLinkEvent })
  fireEvent.click(screen.getByRole('button', { name: 'Link to event' }))
  expect(onLinkEvent).toHaveBeenCalledOnce()
})

test('without the handlers, as for a new file in the queue, no event and no Link to event', () => {
  setup()
  expect(screen.queryByRole('button', { name: 'Link to event' })).toBeNull()
})
