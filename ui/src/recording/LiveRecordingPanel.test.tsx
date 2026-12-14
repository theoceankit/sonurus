import { render, screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { OverlayProvider } from '../OverlayProvider'
import { LiveRecordingView, liveTextNote } from './LiveRecordingPanel'

const ON = { state: 'on' as const, error: null }
const TEXT = [{ start: 0, end: 3, text: 'Okay, let us start.' }]

test('the page says what it is doing, with the time it has recorded', () => {
  render(<OverlayProvider><LiveRecordingView title="Standup" phase="live" elapsed="4:12" live={ON} text={TEXT} /></OverlayProvider>)
  expect(screen.getByRole('heading', { level: 1, name: 'Standup' })).toBeTruthy()
  expect(screen.getByText('Recording')).toBeTruthy()
  expect(screen.getByText('4:12')).toBeTruthy()
  expect(screen.getByText('Okay, let us start.')).toBeTruthy()
  expect(screen.queryByText('Transcribing…')).toBeNull()
})

test('without text it says why, by the state of the light pass', () => {
  expect(liveTextNote(null, false)).toMatch(/^Live text is off/)
  expect(liveTextNote({ state: 'model_missing', error: null }, false)).toMatch(/not downloaded/)
  expect(liveTextNote({ state: 'failed', error: 'Live transcription stopped: it ended unexpectedly' }, true))
    .toBe('Live transcription stopped: it ended unexpectedly. The recording goes on, and its text will be here once it is transcribed.')
  expect(liveTextNote({ state: 'starting', error: null }, false)).toBe('Getting live text ready…')
  expect(liveTextNote(ON, false)).toBeNull()
  expect(liveTextNote(ON, true)).toBeNull()
})

test('stopping, the text stands', () => {
  render(<OverlayProvider><LiveRecordingView title="Standup" phase="stopping" live={ON} text={TEXT} /></OverlayProvider>)
  expect(screen.getByText('Stopping')).toBeTruthy()
  expect(screen.getByText('Okay, let us start.')).toBeTruthy()
})

test('starting while macOS asks for the microphone, the page says to answer the prompt', () => {
  render(<OverlayProvider><LiveRecordingView title="Standup" phase="starting" live={null} text={[]} micPrompt /></OverlayProvider>)
  expect(screen.getByText('Starting')).toBeTruthy()
  expect(screen.getByText('Answer the macOS prompt to allow the microphone.')).toBeTruthy()
  expect(screen.queryByText(/^Live text is off/)).toBeNull()
})
