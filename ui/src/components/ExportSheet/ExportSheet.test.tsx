import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { expect, test, vi } from 'vitest'
import { OverlayProvider } from '../../OverlayProvider'
import { IconButton } from '../IconButton/IconButton'
import { exportParts, type ExportChoices } from './export-choices'
import { ExportSheet } from './ExportSheet'

const DEFAULTS: ExportChoices = { transcript: true, notes: false, speakers: true, speakerLabel: 'name', timestamps: true, highlights: true }

function setup({ choices = {}, hasSpeech = true, hasNote = true, hasAudio = true }: { choices?: Partial<ExportChoices>; hasSpeech?: boolean; hasNote?: boolean; hasAudio?: boolean } = {}) {
  const onExport = vi.fn()
  const onExportAudio = vi.fn()
  const onChange = vi.fn()
  function Harness() {
    const [current, setCurrent] = useState({ ...DEFAULTS, ...choices })
    return (
      <ExportSheet
        trigger={<IconButton icon="export" label="Export" />}
        choices={current}
        onChange={change => { onChange(change); setCurrent(before => ({ ...before, ...change })) }}
        onExport={onExport}
        hasAudio={hasAudio}
        onExportAudio={onExportAudio}
        hasSpeech={hasSpeech}
        hasNote={hasNote}
      />
    )
  }
  render(<OverlayProvider><Harness /></OverlayProvider>)
  return { onExport, onExportAudio, onChange }
}

const open = () => userEvent.click(screen.getByRole('button', { name: 'Export' }))
const toggle = (name: string) => screen.getByRole('switch', { name }) as HTMLButtonElement
const files = () => ['Plain text', 'Markdown', 'JSON'].map(name => screen.getByRole('button', { name }) as HTMLButtonElement)

test('opens on the formats, the first in focus', async () => {
  setup()
  await open()
  expect(screen.getByRole('dialog', { name: 'Export' })).toBeTruthy()
  expect(document.activeElement).toBe(files()[0])
})

const audio = () => screen.getByRole('button', { name: 'Audio' }) as HTMLButtonElement

test('Audio closes the sheet and saves the audio', async () => {
  const { onExport, onExportAudio } = setup()
  await open()
  expect(audio().dataset.notImplemented).toBeUndefined()
  await userEvent.click(audio())
  expect(onExportAudio).toHaveBeenCalledOnce()
  expect(onExport).not.toHaveBeenCalled()
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

test('Audio does not depend on Options: with nothing picked it still saves', async () => {
  setup({ choices: { transcript: false } })
  await open()
  expect(files().every(file => file.disabled)).toBe(true)
  expect(audio().disabled).toBe(false)
})

test('with only the audio to save, Audio is in focus', async () => {
  setup({ hasSpeech: false, hasNote: false })
  await open()
  expect(document.activeElement).toBe(audio())
})

test('without its audio file a recording has Audio off', async () => {
  const { onExportAudio } = setup({ hasAudio: false })
  await open()
  expect(audio().disabled).toBe(true)
  await userEvent.click(audio())
  expect(onExportAudio).not.toHaveBeenCalled()
})

test('a format closes the sheet and is saved', async () => {
  const { onExport } = setup()
  await open()
  await userEvent.click(screen.getByRole('button', { name: 'JSON' }))
  expect(onExport).toHaveBeenCalledExactlyOnceWith('json')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

test('Options shows what goes in, and Back or Escape goes back to the formats', async () => {
  setup()
  await open()
  await userEvent.click(screen.getByRole('button', { name: 'Options' }))
  expect(screen.getByRole('dialog', { name: 'Export options' })).toBeTruthy()
  expect(['Transcript', 'Notes', 'Speaker labels', 'Timestamps', 'Highlights'].map(name => toggle(name).getAttribute('aria-checked'))).toEqual(['true', 'false', 'true', 'true', 'true'])
  await userEvent.click(screen.getByRole('button', { name: 'Back' }))
  expect(screen.getByRole('dialog', { name: 'Export' })).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Options' }))
  await userEvent.keyboard('{Escape}')
  expect(screen.getByRole('dialog', { name: 'Export' })).toBeTruthy()
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

test('Up and Down move through the rows, as in a menu', async () => {
  setup()
  await open()
  await userEvent.keyboard('{ArrowDown}{ArrowDown}')
  expect(document.activeElement).toBe(files()[2])
  await userEvent.keyboard('{ArrowDown}{ArrowDown}')
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Options' }))
  await userEvent.keyboard('{ArrowDown}')
  expect(document.activeElement).toBe(files()[0])
  await userEvent.keyboard('{ArrowUp}')
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Options' }))
})

test('a switch reports its change', async () => {
  const { onChange } = setup()
  await open()
  await userEvent.click(screen.getByRole('button', { name: 'Options' }))
  await userEvent.click(toggle('Notes'))
  expect(onChange).toHaveBeenCalledExactlyOnceWith({ notes: true })
  expect(toggle('Notes').getAttribute('aria-checked')).toBe('true')
})

test('with the transcript off its options are off, and with nothing in, the formats are', async () => {
  setup()
  await open()
  await userEvent.click(screen.getByRole('button', { name: 'Options' }))
  await userEvent.click(toggle('Transcript'))
  for (const name of ['Speaker labels', 'Timestamps', 'Highlights']) expect(toggle(name).disabled).toBe(true)
  expect((screen.getByRole('combobox', { name: 'Show speakers by' }) as HTMLButtonElement).disabled).toBe(true)
  await userEvent.click(screen.getByRole('button', { name: 'Back' }))
  expect(files().every(file => file.disabled)).toBe(true)
})

test('without a note, Notes is off and says why', async () => {
  setup({ hasNote: false, choices: { notes: true } })
  await open()
  await userEvent.click(screen.getByRole('button', { name: 'Options' }))
  expect(toggle('Notes').disabled).toBe(true)
  expect(toggle('Notes').getAttribute('aria-checked')).toBe('false')
  expect(screen.getByText('No notes yet')).toBeTruthy()
})

test('without speech, the note is what goes in', async () => {
  setup({ hasSpeech: false })
  await open()
  expect(files().every(file => !file.disabled)).toBe(true)
  await userEvent.click(screen.getByRole('button', { name: 'Options' }))
  expect(toggle('Transcript').getAttribute('aria-checked')).toBe('false')
  expect(toggle('Transcript').disabled).toBe(true)
  expect(toggle('Notes').getAttribute('aria-checked')).toBe('true')
  expect(screen.getByText('No speech in the recording')).toBeTruthy()
})

test.each([
  [{}, { hasSpeech: true, hasNote: true }, { transcript: true, notes: false, any: true }],
  [{ notes: true }, { hasSpeech: true, hasNote: false }, { transcript: true, notes: false, any: true }],
  [{ transcript: false, notes: true }, { hasSpeech: true, hasNote: true }, { transcript: false, notes: true, any: true }],
  [{ transcript: false }, { hasSpeech: true, hasNote: true }, { transcript: false, notes: false, any: false }],
  [{}, { hasSpeech: false, hasNote: true }, { transcript: false, notes: true, any: true }],
  [{}, { hasSpeech: false, hasNote: false }, { transcript: false, notes: false, any: false }],
])('exportParts(%o, %o)', (choices, subject, parts) => {
  expect(exportParts({ ...DEFAULTS, ...choices }, subject)).toEqual(parts)
})
