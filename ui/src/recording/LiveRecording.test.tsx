import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { ApiProvider } from '../api/ApiProvider'
import { useQueueEventsSync } from '../api/queries'
import { createFixtureClient, FIXTURE_MIC_INPUTS } from '../api/fixtures/fixture-client'
import { dismissAllToasts } from '../components/Toast/toast-store'
import { OverlayProvider } from '../OverlayProvider'
import { createMockElectronAPI } from '../platform/electron-api-mock'
import { EditorScreen } from '../screens/Editor/EditorScreen'
import { SettingsProvider } from '../screens/Settings/SettingsProvider'
import { RecordingProvider, useRecording } from './RecordingProvider'

afterEach(() => {
  dismissAllToasts()
  vi.unstubAllGlobals()
})

function QueueSync() {
  useQueueEventsSync()
  return null
}

let control: ReturnType<typeof useRecording>
const Probe = () => { control = useRecording(); return null }

async function recording() {
  const client = createFixtureClient()
  vi.stubGlobal('electronAPI', createMockElectronAPI())
  render(
    <ApiProvider client={client}><OverlayProvider><RecordingProvider><SettingsProvider>
      <QueueSync /><EditorScreen /><Probe />
    </SettingsProvider></RecordingProvider></OverlayProvider></ApiProvider>,
  )
  await screen.findAllByRole('button', { name: /Weekly product sync/ })
  act(() => control.start({ mic: false, micDeviceId: null, system: true, systemSourceId: '@DEFAULT_MONITOR@', title: 'Standup', model: null, language: null }))
  return client
}

const section = () => screen.queryByRole('region', { name: 'Recording' })

test('the recording stands above the queue in the sidebar without its time or Stop, and goes when queued', async () => {
  const client = await recording()
  await waitFor(() => expect(within(section()!).getByRole('img', { name: 'Recording' })).toBeTruthy())
  expect(within(section()!).getByText('Standup')).toBeTruthy()
  expect(within(section()!).queryByText(/\d:\d\d/)).toBeNull()
  expect(within(section()!).queryByRole('button')).toBeNull()
  act(() => control.stop())
  await waitFor(() => expect(section()).toBeNull())
  expect((await client.getQueue()).jobs.map(job => job.title)).toEqual(['Standup'])
})

const titlebar = () => screen.getByRole('button', { name: 'Toggle sidebar' }).closest('header')!
const control_ = () => within(titlebar()).queryByRole('group', { name: 'Recording' })

test('the title bar shows the recording with the sidebar open or hidden, and its Stop queues it', async () => {
  const client = await recording()
  await waitFor(() => expect(control.phase).toBe('live'))
  expect(within(control_()!).getByLabelText(/^Recording \d+:\d\d$/)).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Toggle sidebar' }))
  expect(control_()).toBeTruthy()
  await userEvent.click(within(control_()!).getByRole('button', { name: 'Stop recording' }))
  await waitFor(async () => expect((await client.getQueue()).jobs.map(job => job.title)).toEqual(['Standup']))
  expect(control_()).toBeNull()
})

test('a source is muted and unmuted from the title bar, one not recorded from the start too', async () => {
  const client = await recording()
  await waitFor(() => expect(control.phase).toBe('live'))
  // Recorded with system audio only: the microphone waits, off.
  await userEvent.click(within(control_()!).getByRole('button', { name: 'Unmute microphone' }))
  await waitFor(async () => expect((await client.getQueue()).recording?.mic.on).toBe(true))
  await userEvent.click(within(control_()!).getByRole('button', { name: 'Mute system audio' }))
  await waitFor(async () => expect((await client.getQueue()).recording?.system.on).toBe(false))
  expect(within(control_()!).getByRole('button', { name: 'Unmute system audio' })).toBeTruthy()
})

test('the arrow of a source switches its device without stopping', async () => {
  const client = await recording()
  await waitFor(() => expect(control.phase).toBe('live'))
  await userEvent.click(within(control_()!).getByRole('button', { name: 'Change microphone' }))
  const current = await screen.findByRole('menuitemradio', { name: 'Default microphone' })
  expect(current.getAttribute('aria-checked')).toBe('true')
  const [webcam] = FIXTURE_MIC_INPUTS
  await userEvent.click(screen.getByRole('menuitemradio', { name: webcam.label }))
  await waitFor(async () => expect((await client.getQueue()).recording?.mic.device).toBe(webcam.id))
  expect(control.phase).toBe('live')
})

test('the sound of each source moves its bars', async () => {
  await recording()
  await waitFor(() => expect(control.phase).toBe('live'))
  const bars = () => [...control_()!.querySelectorAll<HTMLElement>('[aria-hidden="true"] > span')]
  await waitFor(() => expect(bars().some(bar => Number(bar.style.getPropertyValue('--level')) > 0)).toBe(true))
})
