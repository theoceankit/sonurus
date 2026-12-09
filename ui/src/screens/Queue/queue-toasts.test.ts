import { expect, test, vi } from 'vitest'
import { queueSnapshot } from '../../api/fixtures/data'
import { queueEventToast } from './queue-toasts'

test('a finished job is ready, and Open opens its recording', () => {
  const open = vi.fn()
  const toast = queueEventToast({ type: 'job_done', job_id: 'j', title: 'Weekly sync', transcript_id: 18 }, open)
  expect(toast?.message).toBe('"Weekly sync" is ready')
  expect(toast?.type).toBeUndefined()
  toast?.action?.onClick()
  expect(open).toHaveBeenCalledWith(18)
})

test('a finished job the centre follows has no toast: its transcript is open already', () => {
  const event = { type: 'job_done', job_id: 'j', title: 'Weekly sync', transcript_id: 18 } as const
  expect(queueEventToast(event, vi.fn(), 'j')).toBeNull()
  expect(queueEventToast(event, vi.fn(), 'other')?.message).toBe('"Weekly sync" is ready')
  expect(queueEventToast(event, vi.fn(), null)?.message).toBe('"Weekly sync" is ready')
})

test('a failed job is an error, unless the Alignment model dialog takes it', () => {
  const failed = (error_code: string | null) => queueEventToast({
    type: 'job_failed', job_id: 'j', title: 'Weekly sync', error: 'x', error_code, error_language: 'pt',
  }, () => {})
  expect(failed(null)).toEqual({ message: 'Transcription failed: "Weekly sync"', type: 'error' })
  expect(failed('diarization_model_missing')?.type).toBe('error')
  expect(failed('alignment_model_missing')).toBeNull()
  expect(failed('language_not_supported')?.type).toBe('error')
})

test('a failure with a reason the user can act on names it', () => {
  const failed = (error_code: string) => queueEventToast({
    type: 'job_failed', job_id: 'j', title: 'Weekly sync', error: 'x', error_code, error_language: null,
  }, () => {})
  expect(failed('out_of_memory')).toEqual({ message: 'Not enough video memory for "Weekly sync"', type: 'error' })
  expect(failed('out_of_ram')).toEqual({ message: 'Not enough memory for "Weekly sync"', type: 'error' })
  expect(failed('audio_unreadable')).toEqual({ message: 'Could not read the file of "Weekly sync"', type: 'error' })
  expect(failed('whisper_model_unknown')).toEqual({ message: 'Whisper model not available for "Weekly sync"', type: 'error' })
})

test('snapshots say nothing', () => {
  expect(queueEventToast(queueSnapshot(), () => {})).toBeNull()
})

test('a recording that could not be saved, or lost a source, says so', () => {
  expect(queueEventToast({ type: 'recording_failed', title: 'Standup', error: 'No audio was captured from the microphone.' }, () => {}))
    .toEqual({ message: 'Recording error: No audio was captured from the microphone.', type: 'error' })
  expect(queueEventToast({ type: 'recording_source_lost', source: 'mic', title: 'Standup' }, () => {})?.message)
    .toBe('The microphone was disconnected. The recording was stopped and saved.')
  expect(queueEventToast({ type: 'recording_source_lost', source: 'system', title: 'Standup' }, () => {})?.message)
    .toBe('System audio was lost. The recording was stopped and saved.')
})

test('a recording whose system audio held nothing says where macOS allows it, as a hint', () => {
  const toast = queueEventToast({ type: 'recording_system_silent', title: 'Standup' }, () => {})
  expect(toast?.message).toBe(
    'No system audio was heard in "Standup". If something played, allow Sonorus in System Settings → '
    + 'Privacy & Security → Screen & System Audio Recording.',
  )
  expect(toast?.type).toBeUndefined()
  expect(toast?.duration).toBeGreaterThan(6000)
})

test('the hint of silent system audio opens where it is allowed, on an OS that has the page', () => {
  const action = { label: 'Open System Settings', onClick: () => {} }
  const event = { type: 'recording_system_silent' as const, title: 'Standup' }
  expect(queueEventToast(event, () => {}, null, action)?.action).toBe(action)
  expect(queueEventToast(event, () => {}, null, null)?.action).toBeUndefined()
})
