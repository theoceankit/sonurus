import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { OverlayProvider } from '../../OverlayProvider'
import { CalendarRow, type CalendarRowProps } from './CalendarRow'

const setup = (props: Partial<CalendarRowProps> = {}) => {
  const handlers = { onRefresh: vi.fn(), onRename: vi.fn(), onReplaceFile: vi.fn(), onRemove: vi.fn() }
  render(<OverlayProvider><CalendarRow name="Work" kind="url" meta={['41 events', 'Updated 5 min ago']} {...handlers} {...props} /></OverlayProvider>)
  return handlers
}

test('the name and what is known of it', () => {
  setup()
  expect(screen.getByRole('group', { name: 'Work' })).toBeTruthy()
  expect(screen.getByText('41 events')).toBeTruthy()
  expect(screen.getByText('Updated 5 min ago')).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()
})

test('Refresh', async () => {
  const { onRefresh } = setup()
  await userEvent.click(screen.getByRole('button', { name: 'Refresh' }))
  expect(onRefresh).toHaveBeenCalledOnce()
})

test('while refreshing, Refresh is busy', async () => {
  const { onRefresh } = setup({ refreshing: true })
  const refresh = screen.getByRole('button', { name: 'Refresh' })
  expect(refresh.getAttribute('aria-busy')).toBe('true')
  await userEvent.click(refresh)
  expect(onRefresh).not.toHaveBeenCalled()
})

test('the error of the last refresh', () => {
  setup({ error: 'HTTP 404' })
  expect(screen.getByRole('alert').textContent).toBe('Could not update: HTTP 404')
})

test('the menu of an address: Rename and Remove', async () => {
  const { onRename, onRemove } = setup()
  await userEvent.click(screen.getByRole('button', { name: 'More for Work' }))
  expect(screen.queryByRole('menuitem', { name: 'Replace file' })).toBeNull()
  await userEvent.click(screen.getByRole('menuitem', { name: 'Rename' }))
  expect(onRename).toHaveBeenCalledOnce()
  await userEvent.click(screen.getByRole('button', { name: 'More for Work' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Remove' }))
  expect(onRemove).toHaveBeenCalledOnce()
})

test('the menu of a file: Replace file too', async () => {
  const { onReplaceFile } = setup({ kind: 'file' })
  await userEvent.click(screen.getByRole('button', { name: 'More for Work' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Replace file' }))
  expect(onReplaceFile).toHaveBeenCalledOnce()
})
