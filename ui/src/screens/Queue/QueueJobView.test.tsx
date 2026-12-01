import { render, screen } from '@testing-library/react'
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
