import { fireEvent, render, screen, within } from '@testing-library/react'
import { expect, test } from 'vitest'
import { QueueJobView } from './QueueJobView'

test('a failed job says what to do under its status, and keeps the raw error folded', () => {
  render(
    <QueueJobView
      title="Old call" status="failed" statusText="Not enough video memory"
      advice="Close apps that use the graphics card, such as games, then retry. Or turn off the GPU in Settings."
      error="CUDA out of memory. Tried to allocate 2.00 GiB"
    />,
  )
  expect(screen.getByText('Not enough video memory')).toBeTruthy()
  expect(screen.getByText(/Close apps that use the graphics card/)).toBeTruthy()
  expect(screen.queryByText(/Tried to allocate/)).toBeNull()
  expect(screen.getByRole('button', { name: 'Show log' })).toBeTruthy()
})

test('without advice there is no line for it', () => {
  const { container } = render(<QueueJobView title="Old call" status="failed" statusText="Transcription failed" error="boom" />)
  expect(container.querySelectorAll('p')).toHaveLength(1)
})

test('once its header has scrolled away a running job keeps its title, step and time in a compact bar', () => {
  const { container } = render(
    <QueueJobView title="Weekly sync" status="running" statusText="Transcribing audio…" elapsed="8s" onDelete={() => {}}>
      <p>Text so far</p>
    </QueueJobView>,
  )
  expect(container.querySelectorAll('header')).toHaveLength(0)
  const scroll = container.querySelector<HTMLElement>('h1')!.closest('[class*="scroll"]')!
  fireEvent.scroll(scroll, { target: { scrollTop: 400 } })
  const bar = container.querySelector('header')!
  expect(bar.textContent).toContain('Weekly sync')
  expect(bar.textContent).toContain('Transcribing audio…')
  expect(bar.textContent).toContain('8s')
  // Its own More, not the transcript's buttons.
  expect(within(bar).getByRole('button', { name: 'More' })).toBeTruthy()
  expect(within(bar).queryByRole('button', { name: 'Copy transcript' })).toBeNull()
  fireEvent.scroll(scroll, { target: { scrollTop: 0 } })
  expect(container.querySelectorAll('header')).toHaveLength(0)
})
