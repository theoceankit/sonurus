import { fireEvent, render, screen, within } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { MenuAction } from '../../components/Menu/Menu'
import { OverlayProvider } from '../../OverlayProvider'
import { QueueJobView, type QueueJobViewProps } from './QueueJobView'

const show = (props: QueueJobViewProps) => render(<OverlayProvider><QueueJobView {...props} /></OverlayProvider>)

test('a new file has the header of a recording, with nothing to copy, export, rename or delete as one', () => {
  const { container } = show({ title: 'Old call', date: '7 Dec 2026, 09:05', language: 'English', job: { status: 'waiting', statusText: 'Waiting in the queue' } })
  const header = container.querySelector('header')!
  expect(within(header).getByRole('heading', { name: 'Old call' })).toBeTruthy()
  expect(within(header).queryByRole('button', { name: 'Old call' })).toBeNull()
  expect(screen.getByText('7 Dec 2026, 09:05')).toBeTruthy()
  expect((within(header).getByRole('button', { name: 'Copy transcript' }) as HTMLButtonElement).disabled).toBe(true)
  expect((within(header).getByRole('button', { name: 'Export' }) as HTMLButtonElement).disabled).toBe(true)
})

test("the job's items are in the header's More, without Delete recording", async () => {
  const onRemove = vi.fn()
  show({
    title: 'Old call',
    job: { status: 'waiting', statusText: 'Waiting in the queue' },
    menu: <MenuAction icon="close" onSelect={onRemove}>Remove from queue</MenuAction>,
  })
  fireEvent.pointerDown(screen.getByRole('button', { name: 'More' }), { button: 0, pointerType: 'mouse' })
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove from queue' }))
  expect(onRemove).toHaveBeenCalled()
  expect(screen.queryByRole('menuitem', { name: 'Delete recording' })).toBeNull()
})

test('a failed job says what to do under its status, and keeps the raw error folded', () => {
  show({
    title: 'Old call',
    job: {
      status: 'failed', statusText: 'Not enough video memory', onRetry: () => {},
      advice: 'Close apps that use the graphics card, such as games, then retry. Or turn off the GPU in Settings.',
      error: 'CUDA out of memory. Tried to allocate 2.00 GiB',
    },
  })
  expect(screen.getByText('Not enough video memory')).toBeTruthy()
  expect(screen.getByText(/Close apps that use the graphics card/)).toBeTruthy()
  expect(screen.queryByText(/Tried to allocate/)).toBeNull()
  expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Show log' })).toBeTruthy()
})

test('once its header has scrolled away a running job keeps its title, step and time in a compact bar', () => {
  const { container } = show({ title: 'Weekly sync', job: { status: 'running', statusText: 'Transcribing audio…', elapsed: '8s' }, children: <p>Text so far</p> })
  expect(container.querySelectorAll('header')).toHaveLength(1)
  const scroll = container.querySelector<HTMLElement>('h1')!.closest('[class*="scroll"]')!
  fireEvent.scroll(scroll, { target: { scrollTop: 400 } })
  const bar = container.querySelectorAll('header')[1]
  expect(bar.textContent).toContain('Weekly sync')
  expect(bar.textContent).toContain('Transcribing audio…')
  expect(bar.textContent).toContain('8s')
  expect(within(bar).getByRole('button', { name: 'More' })).toBeTruthy()
  fireEvent.scroll(scroll, { target: { scrollTop: 0 } })
  expect(container.querySelectorAll('header')).toHaveLength(1)
})
