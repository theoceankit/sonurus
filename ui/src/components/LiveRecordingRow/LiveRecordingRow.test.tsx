import { render, screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { LiveRecordingRow } from './LiveRecordingRow'

test('while live: the dot and the title, without a time or Stop', () => {
  render(<LiveRecordingRow title="Standup" phase="live" />)
  screen.getByRole('img', { name: 'Recording' })
  screen.getByText('Standup')
  expect(screen.queryByRole('button')).toBeNull()
  expect(screen.queryByText(/\d:\d\d/)).toBeNull()
})

test('starting and stopping show only in the label of the dot, not as text', () => {
  const { rerender } = render(<LiveRecordingRow title="Standup" phase="starting" />)
  screen.getByRole('img', { name: 'Starting' })
  expect(screen.queryByText('Starting')).toBeNull()
  rerender(<LiveRecordingRow title="Standup" phase="stopping" />)
  screen.getByRole('img', { name: 'Stopping' })
  expect(screen.queryByText('Stopping')).toBeNull()
  expect(screen.queryByRole('button')).toBeNull()
})
