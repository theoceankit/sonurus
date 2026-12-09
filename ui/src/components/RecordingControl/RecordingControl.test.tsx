import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ComponentProps } from 'react'
import { expect, test, vi } from 'vitest'
import { OverlayProvider } from '../../OverlayProvider'
import { RecordingControl, type RecordingSourceState } from './RecordingControl'

const MIC: RecordingSourceState = {
  on: true,
  device: 'default-microphone',
  devices: [{ value: 'default-microphone', label: 'Default microphone' }, { value: 'maono', label: 'Maono' }],
  level: -20,
}
const SYSTEM: RecordingSourceState = { on: false, device: 'default', devices: [{ value: 'default', label: 'System audio (default)' }] }

function setup(props: Partial<ComponentProps<typeof RecordingControl>> = {}) {
  const handlers = { onToggle: vi.fn(), onDeviceChange: vi.fn(), onStop: vi.fn() }
  render(
    <OverlayProvider>
      <RecordingControl phase="live" elapsed="12:34" mic={MIC} system={SYSTEM} {...handlers} {...props} />
    </OverlayProvider>,
  )
  return handlers
}

test('a source on mutes, a source off unmutes', async () => {
  const { onToggle } = setup()
  await userEvent.click(screen.getByRole('button', { name: 'Mute microphone' }))
  await userEvent.click(screen.getByRole('button', { name: 'Unmute system audio' }))
  expect(onToggle.mock.calls).toEqual([['mic'], ['system']])
})

test('the arrow chooses a device, the current one checked', async () => {
  const { onDeviceChange } = setup()
  await userEvent.click(screen.getByRole('button', { name: 'Change microphone' }))
  expect((await screen.findByRole('menuitemradio', { name: 'Default microphone' })).getAttribute('aria-checked')).toBe('true')
  await userEvent.click(screen.getByRole('menuitemradio', { name: 'Maono' }))
  expect(onDeviceChange).toHaveBeenCalledWith('mic', 'maono')
})

test('Stop stops at once', async () => {
  const { onStop } = setup()
  expect(screen.getByLabelText('Recording 12:34')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Stop recording' }))
  expect(onStop).toHaveBeenCalledOnce()
})

test('a source waiting for the backend still takes clicks; one not on this computer does nothing', async () => {
  const { onToggle } = setup({
    mic: { ...MIC, pending: true },
    system: { ...SYSTEM, devices: [], unavailable: 'No system audio can be recorded on this computer' },
  })
  const mic = screen.getByRole('button', { name: 'Mute microphone' })
  expect(mic.getAttribute('aria-busy')).toBe('true')
  await userEvent.click(mic)
  await userEvent.click(screen.getByRole('button', { name: 'No system audio can be recorded on this computer' }))
  expect(onToggle.mock.calls).toEqual([['mic']])
  expect(screen.queryByRole('button', { name: 'Change system audio' })).toBeNull()
})

test('starting and stopping only show, without Stop or device menus', async () => {
  const { onToggle } = setup({ phase: 'starting', elapsed: '0:00' })
  expect(screen.getByText('Starting')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Stop recording' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Change microphone' })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Mute microphone' }))
  expect(onToggle).not.toHaveBeenCalled()
})

test('the time opens the recording, only while it is live', async () => {
  const onOpen = vi.fn()
  setup({ onOpen })
  await userEvent.click(screen.getByRole('button', { name: 'Recording 12:34' }))
  expect(onOpen).toHaveBeenCalledOnce()
})

test('starting, the time is not a button', () => {
  setup({ phase: 'starting', onOpen: vi.fn() })
  expect(screen.queryByRole('button', { name: /^Recording/ })).toBeNull()
})
