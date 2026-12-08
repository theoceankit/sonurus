import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ComponentProps } from 'react'
import { expect, test, vi } from 'vitest'
import { OverlayProvider } from '../../OverlayProvider'
import { QueueStatus } from './QueueStatus'

function setup(props: Partial<ComponentProps<typeof QueueStatus>> = {}) {
  const handlers = { onOpen: vi.fn(), onToggle: vi.fn() }
  render(
    <OverlayProvider>
      <QueueStatus state="running" count={5} hint='Transcribing "Weekly sync", 4 waiting' {...handlers} {...props} />
    </OverlayProvider>,
  )
  return handlers
}

test('running: the state and the number of jobs; the plate opens the queue, its button pauses it', async () => {
  const { onOpen, onToggle } = setup()
  const open = screen.getByRole('button', { name: 'Show queue: Transcribing "Weekly sync", 4 waiting' })
  expect(open.textContent).toBe('Transcribing5')
  await userEvent.click(open)
  await userEvent.click(screen.getByRole('button', { name: 'Pause queue' }))
  expect(onOpen).toHaveBeenCalledOnce()
  expect(onToggle).toHaveBeenCalledOnce()
})

test('paused: says the transcription is paused and offers Resume queue', () => {
  setup({ state: 'paused', hint: 'Transcription paused, 5 waiting' })
  expect(screen.getByRole('button', { name: /^Show queue/ }).textContent).toBe('Transcription paused5')
  expect(screen.getByRole('button', { name: 'Resume queue' })).toBeTruthy()
})

test('only failed jobs: how many failed, and no button to pause or resume', () => {
  setup({ state: 'failed', count: 2, hint: '2 failed' })
  expect(screen.getByRole('button', { name: /^Show queue/ }).textContent).toBe('2 transcriptions failed')
  expect(screen.getAllByRole('button')).toHaveLength(1)
})

test('one failed job is said in the singular', () => {
  setup({ state: 'failed', count: 1, hint: '1 failed' })
  expect(screen.getByRole('button', { name: /^Show queue/ }).textContent).toBe('1 transcription failed')
})

test('a failed job among others that run shows a dot', () => {
  setup({ hasFailed: true })
  expect(screen.getByRole('button', { name: /^Show queue/ }).querySelectorAll('[aria-hidden]')).toHaveLength(1)
})

test('no dot while nothing failed', () => {
  setup()
  expect(screen.getByRole('button', { name: /^Show queue/ }).querySelectorAll('[aria-hidden]')).toHaveLength(0)
})
