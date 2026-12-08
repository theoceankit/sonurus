import { fireEvent, render, screen } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { JobStatus } from './JobStatus'

test('a job waiting while the queue is paused resumes it from its status line', () => {
  const onQueueToggle = vi.fn()
  render(<JobStatus status="waiting" statusText="Waiting, transcription paused" paused onQueueToggle={onQueueToggle} />)
  fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
  expect(onQueueToggle).toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull()
})

test('a waiting or running job in a running queue can pause it', () => {
  const { rerender } = render(<JobStatus status="waiting" statusText="Waiting in the queue" onQueueToggle={() => {}} />)
  expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy()
  rerender(<JobStatus status="running" statusText="Transcribing audio…" elapsed="8s" onQueueToggle={() => {}} />)
  expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy()
  expect(screen.getByText('8s')).toBeTruthy()
})

test('a failed job has Retry in place of the queue, and its log folded', () => {
  const onRetry = vi.fn()
  render(<JobStatus status="failed" statusText="Transcription failed" error="boom" paused onQueueToggle={() => {}} onRetry={onRetry} />)
  expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(onRetry).toHaveBeenCalled()
  expect(screen.queryByText('boom')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Show log' }))
  expect(screen.getByText('boom')).toBeTruthy()
})

test('without advice there is no line for it', () => {
  const { container } = render(<JobStatus status="failed" statusText="Transcription failed" error="boom" />)
  expect(container.querySelectorAll('p')).toHaveLength(1)
})

test('the live region announces the status, not the running clock or the log', () => {
  const { unmount } = render(<JobStatus status="running" statusText="Transcribing audio…" elapsed="8s" onQueueToggle={() => {}} />)
  // A timer is not announced on every tick, even inside a live region.
  expect(screen.getByRole('timer').textContent).toBe('8s')
  unmount()
  render(<JobStatus status="failed" statusText="Transcription failed" error="boom" initialLogOpen />)
  expect(screen.getByText('boom').closest('[role="status"]')).toBeNull()
  expect(screen.getByRole('status').textContent).toContain('Transcription failed')
})
