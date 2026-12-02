import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { jobNoticeText, TranscriptJobNotice } from './TranscriptJobNotice'

test('says what the job of the recording does', () => {
  expect(jobNoticeText({ kind: 'transcribe_again', status: 'waiting' })).toBe('Waiting in the queue to be transcribed again')
  expect(jobNoticeText({ kind: 'transcribe_again', status: 'running' })).toBe('Transcribing again…')
  expect(jobNoticeText({ kind: 'identify_speakers', status: 'running' })).toBe('Identifying speakers…')
  expect(jobNoticeText({ kind: 'identify_speakers', status: 'failed' })).toBe('Identifying speakers failed')
})

test('shows the job in the queue', async () => {
  const onShowJob = vi.fn()
  render(<TranscriptJobNotice job={{ kind: 'transcribe_again', status: 'waiting' }} onShowJob={onShowJob} />)
  expect(screen.getByRole('status').textContent).toMatch(/can be changed once the recording leaves the queue/)
  await userEvent.click(screen.getByRole('button', { name: 'Show in queue' }))
  expect(onShowJob).toHaveBeenCalledOnce()
})

test('a failed job says the recording is as it was', () => {
  render(<TranscriptJobNotice job={{ kind: 'identify_speakers', status: 'failed' }} />)
  expect(screen.getByRole('status').textContent).toMatch(/recording is as it was\. Retry or delete the job in the queue/)
})
