import { render as renderBare, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactElement } from 'react'
import { expect, test, vi } from 'vitest'
import { OverlayProvider } from '../../OverlayProvider'
import { RecordingRow } from './RecordingRow'

// Titles cut to fit show in tooltips, which need the provider of the app.
const render = (ui: ReactElement) => renderBare(ui, { wrapper: OverlayProvider })

const speakers = ['Anna Petrova', 'Mark Ellis', 'Lena Kovacs', 'Oliver Grant', 'Priya Shah']
  .map((name, i) => ({ id: name, name, color: 1 as const, title: `${i}` }))

test('shows the title and acts on a click', async () => {
  const onClick = vi.fn()
  render(<RecordingRow title="Weekly product sync" onClick={onClick} />)
  await userEvent.click(screen.getByRole('button', { name: /Weekly product sync/ }))
  expect(onClick).toHaveBeenCalledOnce()
})

test('works from the keyboard', async () => {
  const onClick = vi.fn()
  render(<RecordingRow title="Weekly product sync" onClick={onClick} />)
  await userEvent.tab()
  await userEvent.keyboard('{Enter}')
  await userEvent.keyboard(' ')
  expect(onClick).toHaveBeenCalledTimes(2)
})

test('says which row is open', () => {
  const { rerender } = render(<RecordingRow title="A" />)
  expect(screen.getByRole('button').getAttribute('aria-current')).toBeNull()
  rerender(<RecordingRow title="A" current />)
  expect(screen.getByRole('button').getAttribute('aria-current')).toBe('true')
})

test('says whether a row is selected, once it can be', () => {
  const { rerender } = render(<RecordingRow title="A" />)
  expect(screen.getByRole('button').getAttribute('aria-pressed')).toBeNull()
  rerender(<RecordingRow title="A" selected={false} />)
  expect(screen.getByRole('button', { pressed: false })).toBeTruthy()
  rerender(<RecordingRow title="A" current selected />)
  expect(screen.getByRole('button', { pressed: true })).toBeTruthy()
})

test('the dot appears only when the recording needs review', () => {
  const { rerender } = render(<RecordingRow title="A" />)
  expect(screen.queryByRole('img', { name: 'New' })).toBeNull()
  rerender(<RecordingRow title="A" isNew />)
  expect(screen.getByRole('img', { name: 'New' })).toBeTruthy()
})

test('shows three avatars at most, with no count of the rest', () => {
  render(<RecordingRow title="A" speakers={speakers} />)
  expect(screen.getByText('AP')).toBeTruthy()
  expect(screen.getByText('LK')).toBeTruthy()
  expect(screen.queryByText('OG')).toBeNull()
  expect(screen.queryByText('+2')).toBeNull()
})

test('a recording without speakers has no stack', () => {
  render(<RecordingRow title="A" />)
  expect(screen.getByRole('button').querySelector('[class*="stack"]')).toBeNull()
})

test('a row whose menu is open looks as under the pointer', () => {
  const { rerender } = render(<RecordingRow title="A" />)
  expect(screen.getByRole('button').className).not.toMatch(/menuOpen/)
  rerender(<RecordingRow title="A" menuOpen />)
  expect(screen.getByRole('button').className).toMatch(/menuOpen/)
})

test('renaming puts a field with the title in place of the row button', async () => {
  const onRenameDone = vi.fn()
  render(<RecordingRow title="Weekly sync" isNew speakers={speakers} renaming onRenameDone={onRenameDone} />)
  expect(screen.queryByRole('button')).toBeNull()
  const field = screen.getByRole('textbox', { name: 'Recording title' }) as HTMLInputElement
  expect(field.value).toBe('Weekly sync')
  expect(document.activeElement).toBe(field)
  // The dot and the avatars stay where they were.
  expect(screen.getByRole('img', { name: 'New' })).toBeTruthy()
  expect(screen.getByText('AP')).toBeTruthy()
  await userEvent.keyboard('Renamed{Enter}')
  expect(onRenameDone).toHaveBeenCalledExactlyOnceWith('Renamed')
})

test('Escape in the field gives nothing', async () => {
  const onRenameDone = vi.fn()
  render(<RecordingRow title="Weekly sync" renaming onRenameDone={onRenameDone} />)
  await userEvent.keyboard('Renamed{Escape}')
  expect(onRenameDone).toHaveBeenCalledExactlyOnceWith(null)
})

test('a title cut to fit shows whole in a tooltip, one that fits has none', async () => {
  const LONG = 'Quarterly planning with the design, research and engineering teams'
  render(<><RecordingRow title="Standup" /><RecordingRow title={LONG} /></>)
  // jsdom has no layout: the long title is wider than its place.
  const title = screen.getByText(LONG)
  Object.defineProperty(title, 'scrollWidth', { configurable: true, value: 400 })
  Object.defineProperty(title, 'clientWidth', { configurable: true, value: 120 })
  screen.getByRole('button', { name: 'Standup' }).focus()
  expect(screen.queryByRole('tooltip')).toBeNull()
  screen.getByRole('button', { name: LONG }).focus()
  expect((await screen.findByRole('tooltip')).textContent).toBe(LONG)
})
