import { fireEvent, render as renderBare, screen } from '@testing-library/react'
import type { ReactElement } from 'react'
import { expect, test, vi } from 'vitest'
import { OverlayProvider } from '../../OverlayProvider'
import { LiveRecordingRow } from './LiveRecordingRow'

// Titles cut to fit show in tooltips, which need the provider of the app.
const render = (ui: ReactElement) => renderBare(ui, { wrapper: OverlayProvider })

test('while live: the dot and the title, without a time or Stop', () => {
  render(<LiveRecordingRow title="Standup" phase="live" />)
  screen.getByRole('img', { name: 'Recording' })
  screen.getByText('Standup')
  expect(screen.queryByRole('button', { name: /stop/i })).toBeNull()
  expect(screen.queryByText(/\d:\d\d/)).toBeNull()
})

test('starting and stopping show only in the label of the dot, not as text', () => {
  const { rerender } = render(<LiveRecordingRow title="Standup" phase="starting" />)
  screen.getByRole('img', { name: 'Starting' })
  expect(screen.queryByText('Starting')).toBeNull()
  rerender(<LiveRecordingRow title="Standup" phase="stopping" />)
  screen.getByRole('img', { name: 'Stopping' })
  expect(screen.queryByText('Stopping')).toBeNull()
})

test('the row opens the recording and says when its page is open', () => {
  const onClick = vi.fn()
  const { rerender } = render(<LiveRecordingRow title="Standup" phase="live" onClick={onClick} />)
  const row = screen.getByRole('button', { name: 'Recording Standup' })
  expect(row.getAttribute('aria-current')).toBeNull()
  fireEvent.click(row)
  expect(onClick).toHaveBeenCalledOnce()
  rerender(<LiveRecordingRow title="Standup" phase="live" onClick={onClick} selected />)
  expect(row.getAttribute('aria-current')).toBe('true')
})

test('the row takes the props of a menu trigger and stays tinted while its menu is open', () => {
  const onContextMenu = vi.fn()
  let ref: HTMLButtonElement | null = null
  const { rerender } = render(<LiveRecordingRow title="Standup" phase="live" ref={element => { ref = element }} data-state="closed" onContextMenu={onContextMenu} />)
  const row = screen.getByRole('button', { name: 'Recording Standup' })
  expect(ref).toBe(row)
  expect(row.getAttribute('data-state')).toBe('closed')
  fireEvent.contextMenu(row)
  expect(onContextMenu).toHaveBeenCalledOnce()
  const plain = row.className
  rerender(<LiveRecordingRow title="Standup" phase="live" menuOpen />)
  expect(row.className).not.toBe(plain)
})
