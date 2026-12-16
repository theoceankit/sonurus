import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
import { getTitlebarButton } from '../test-queries'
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

async function recording(options: Parameters<typeof createFixtureClient>[0] = {}) {
  const client = createFixtureClient(options)
  vi.stubGlobal('electronAPI', createMockElectronAPI())
  render(
    <ApiProvider client={client}><OverlayProvider><RecordingProvider><SettingsProvider>
      <QueueSync /><EditorScreen /><Probe />
    </SettingsProvider></RecordingProvider></OverlayProvider></ApiProvider>,
  )
  await screen.findAllByText('Weekly product sync')
  act(() => control.start({ mic: false, micDeviceId: null, system: true, systemSourceId: '@DEFAULT_MONITOR@', title: 'Standup', model: null, language: null }))
  return client
}

// Found by label: a role query over the whole Editor costs a quarter of a second,
// more on CI, and these run many times a test (docs/ui/electron/development.md).
const section = () => screen.queryByLabelText('Recording', { selector: 'section' })

test('the recording stands above the queue in the sidebar without its time or Stop, and goes when queued', async () => {
  const client = await recording()
  await waitFor(() => expect(within(section()!).getByRole('img', { name: 'Recording' })).toBeTruthy())
  expect(within(section()!).getByText('Standup')).toBeTruthy()
  expect(within(section()!).queryByText(/\d:\d\d/)).toBeNull()
  // The row itself is the one button: it opens the recording's page.
  expect(within(section()!).getAllByRole('button').map(button => button.textContent)).toEqual(['Standup'])
  act(() => control.stop())
  await waitFor(() => expect(section()).toBeNull())
  expect((await client.getQueue()).jobs.map(job => job.title)).toEqual(['Standup'])
})

const titlebar = () => getTitlebarButton('Toggle sidebar').closest('header')!
const control_ = () => within(titlebar()).queryByLabelText('Recording', { selector: '[role="group"]' })

test('the title bar shows the recording with the sidebar open or hidden, and its Stop queues it', async () => {
  const client = await recording()
  await waitFor(() => expect(control.phase).toBe('live'))
  expect(within(control_()!).getByLabelText(/^Recording \d+:\d\d$/)).toBeTruthy()
  await userEvent.click(getTitlebarButton('Toggle sidebar'))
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
  const menu = (await screen.findByText('Default microphone')).closest<HTMLElement>('[role="menu"]')!
  const current = within(menu).getByRole('menuitemradio', { name: 'Default microphone' })
  expect(current.getAttribute('aria-checked')).toBe('true')
  const [webcam] = FIXTURE_MIC_INPUTS
  await userEvent.click(within(menu).getByRole('menuitemradio', { name: webcam.label }))
  await waitFor(async () => expect((await client.getQueue()).recording?.mic.device).toBe(webcam.id))
  expect(control.phase).toBe('live')
})

test('the sound of each source moves its bars', async () => {
  await recording()
  await waitFor(() => expect(control.phase).toBe('live'))
  const bars = () => [...control_()!.querySelectorAll<HTMLElement>('[aria-hidden="true"] > span')]
  await waitFor(() => expect(bars().some(bar => Number(bar.style.getPropertyValue('--level')) > 0)).toBe(true))
})

// The menu of the Recording row in the sidebar, by a right click.
const row = () => within(section()!).getByRole('button', { name: /Standup$/ })
async function openRowMenu() {
  fireEvent.contextMenu(row())
  return screen.findByRole('menu')
}
const items = (menu: HTMLElement) => within(menu).getAllByRole('menuitem')

test('a right click on the Recording row opens its menu: Show recording, the sources, Stop recording', async () => {
  await recording()
  await waitFor(() => expect(control.phase).toBe('live'))
  const menu = await openRowMenu()
  // Recorded with system audio only: the microphone waits, off.
  expect(items(menu).map(item => item.textContent)).toEqual(['Show recording', 'Unmute microphone', 'Mute system audio', 'Stop recording'])
  expect(items(menu).every(item => item.getAttribute('aria-disabled') !== 'true')).toBe(true)
  expect(within(menu).getAllByRole('separator')).toHaveLength(2)
})

test('the sources of the row menu mute and unmute as those of the title bar', async () => {
  const client = await recording()
  await waitFor(() => expect(control.phase).toBe('live'))
  await userEvent.click(within(await openRowMenu()).getByRole('menuitem', { name: 'Unmute microphone' }))
  await waitFor(async () => expect((await client.getQueue()).recording?.mic.on).toBe(true))
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
  expect(within(await openRowMenu()).getByRole('menuitem', { name: 'Mute microphone' })).toBeTruthy()
  await userEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Mute system audio' }))
  await waitFor(async () => expect((await client.getQueue()).recording?.system.on).toBe(false))
  expect(within(control_()!).getByRole('button', { name: 'Unmute system audio' })).toBeTruthy()
  expect(control.phase).toBe('live')
})

test('Stop recording of the row menu stops at once and queues it', async () => {
  const client = await recording()
  await waitFor(() => expect(control.phase).toBe('live'))
  await userEvent.click(within(await openRowMenu()).getByRole('menuitem', { name: 'Stop recording' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  await waitFor(() => expect(section()).toBeNull())
  expect((await client.getQueue()).jobs.map(job => job.title)).toEqual(['Standup'])
})

test('system audio this computer cannot record is a dim item that says so', async () => {
  await recording({ captureSources: [] })
  // Started with the microphone only, as New recording does without system audio.
  act(() => control.stop())
  await waitFor(() => expect(section()).toBeNull())
  act(() => control.start({ mic: true, micDeviceId: null, system: false, systemSourceId: null, title: 'Standup', model: null, language: null }))
  await waitFor(() => expect(control.phase).toBe('live'))
  const menu = await openRowMenu()
  const system = within(menu).getByRole('menuitem', { name: 'System audio not available' })
  expect(system.getAttribute('aria-disabled')).toBe('true')
  expect(within(menu).getByRole('menuitem', { name: 'Mute microphone' }).getAttribute('aria-disabled')).toBeNull()
})

test('while starting and stopping only Show recording of the row menu works', async () => {
  // The backend's answers held back as long as the test says.
  const client = createFixtureClient()
  const { startRecording, stopRecording } = client
  let answerStart: () => void = () => {}
  let holdStop = false
  client.startRecording = request => new Promise(resolve => { answerStart = () => resolve(startRecording(request)) })
  client.stopRecording = () => (holdStop ? new Promise(() => {}) : stopRecording())
  vi.stubGlobal('electronAPI', createMockElectronAPI())
  render(
    <ApiProvider client={client}><OverlayProvider><RecordingProvider><SettingsProvider>
      <QueueSync /><EditorScreen /><Probe />
    </SettingsProvider></RecordingProvider></OverlayProvider></ApiProvider>,
  )
  await screen.findAllByText('Weekly product sync')
  act(() => control.start({ mic: false, micDeviceId: null, system: true, systemSourceId: '@DEFAULT_MONITOR@', title: 'Standup', model: null, language: null }))
  await waitFor(() => expect(control.phase).toBe('starting'))
  // Each item but Show recording is dim; before the backend answers no source records yet.
  const enabled = (menu: HTMLElement) => items(menu).filter(item => item.getAttribute('aria-disabled') !== 'true').map(item => item.textContent)
  let menu = await openRowMenu()
  expect(items(menu)).toHaveLength(4)
  expect(enabled(menu)).toEqual(['Show recording'])
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
  await act(async () => { answerStart() })
  await waitFor(() => expect(control.phase).toBe('live'))
  holdStop = true
  act(() => control.stop())
  await waitFor(() => expect(control.phase).toBe('stopping'))
  menu = await openRowMenu()
  expect(items(menu).map(item => item.textContent)).toEqual(['Show recording', 'Unmute microphone', 'Mute system audio', 'Stop recording'])
  expect(enabled(menu)).toEqual(['Show recording'])
})
