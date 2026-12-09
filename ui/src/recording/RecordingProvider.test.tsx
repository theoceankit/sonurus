import { act, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { ApiProvider } from '../api/ApiProvider'
import { BROKEN_MIC, BROKEN_MIC_ERROR, BROKEN_SOURCE, BROKEN_SOURCE_ERROR, DENIED_MIC, DENIED_MIC_ERROR, createFixtureClient } from '../api/fixtures/fixture-client'
import { useQueueEventsSync } from '../api/queries'
import { dismissAllToasts } from '../components/Toast/toast-store'
import { OverlayProvider } from '../OverlayProvider'
import { createMockElectronAPI } from '../platform/electron-api-mock'
import { resetMemorySettings, settingsStore } from '../platform/settings'
import { RecordingProvider, useElapsedSeconds, useRecording, type RecordingRequest } from './RecordingProvider'

afterEach(() => {
  dismissAllToasts()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

// An OS whose settings have the page of a capture permission (macOS, Windows), or none (Linux).
function os(platform: string, pages = platform !== 'linux') {
  const opened: string[] = []
  vi.stubGlobal('electronAPI', createMockElectronAPI({
    getPlatform: async () => platform,
    canOpenPrivacySettings: async () => pages,
    openPrivacySettings: async kind => { opened.push(kind); return pages },
  }))
  return opened
}

const HINT = 'Answer the macOS prompt to allow the microphone.'
const REQUEST: RecordingRequest = { mic: true, micDeviceId: null, system: true, systemSourceId: '@DEFAULT_MONITOR@', title: 'Standup', model: null, language: null }

let control: ReturnType<typeof useRecording>
function Probe() {
  control = useRecording()
  const seconds = useElapsedSeconds(control.startedAt)
  return <span data-testid="state">{`${control.phase} ${control.title} ${seconds}`}</span>
}
function QueueSync() {
  useQueueEventsSync()
  return null
}

function setup(client = createFixtureClient()) {
  render(<ApiProvider client={client}><OverlayProvider><RecordingProvider><QueueSync /><Probe /></RecordingProvider></OverlayProvider></ApiProvider>)
  return client
}
const state = () => screen.getByTestId('state').textContent

test('starting, then recording with a time that counts from the start; stop queues it and ends', async () => {
  const client = createFixtureClient()
  // The backend takes its time to start the tracks.
  let started!: () => void
  const ready = new Promise<void>(resolve => { started = resolve })
  const startRecording = client.startRecording
  client.startRecording = async request => { await ready; return startRecording(request) }
  setup(client)
  act(() => control.start(REQUEST))
  expect(state()).toBe('starting Standup 0')
  await act(async () => started())
  await waitFor(() => expect(state()).toBe('live Standup 0'))
  expect((await client.getQueue()).recording).toMatchObject({ phase: 'live', title: 'Standup', mic: { on: true }, system: { on: true } })
  act(() => control.start(REQUEST))
  act(() => control.stop())
  expect(state()).toMatch(/^stopping Standup/)
  await waitFor(() => expect(state()).toBe('idle  0'))
  const queue = await client.getQueue()
  expect(queue.recording).toBeNull()
  expect(queue.jobs.map(job => job.title)).toEqual(['Standup'])
})

test('a window opened mid-recording shows it live, with the time since it started, and can stop it', async () => {
  const client = createFixtureClient()
  await client.startRecording({ mic: true, mic_device: null, system: false, system_source: null, title: 'Standup', whisper_model: null, language: null })
  vi.useFakeTimers({ shouldAdvanceTime: true })
  await act(async () => { vi.advanceTimersByTime(90_000) })
  setup(client)
  await waitFor(() => expect(state()).toBe('live Standup 90'))
  act(() => control.stop())
  await waitFor(() => expect(state()).toBe('idle  0'))
  expect((await client.getQueue()).jobs.map(job => job.title)).toEqual(['Standup'])
})

test('the time goes on while it records', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  setup()
  act(() => control.start(REQUEST))
  await waitFor(() => expect(state()).toBe('live Standup 0'))
  await act(async () => { vi.advanceTimersByTime(62_000) })
  expect(state()).toBe('live Standup 62')
})

test('a recording that cannot start says why and leaves nothing running', async () => {
  const client = setup()
  act(() => control.start({ ...REQUEST, systemSourceId: BROKEN_SOURCE }))
  expect(await screen.findByText(`Could not start recording: ${BROKEN_SOURCE_ERROR}`)).toBeTruthy()
  expect(state()).toBe('idle  0')
  expect((await client.getQueue()).recording).toBeNull()
})

test('a microphone the system refused says so, with a button that opens where to allow it', async () => {
  const opened = os('darwin')
  setup()
  act(() => control.start({ ...REQUEST, micDeviceId: DENIED_MIC }))
  expect(await screen.findByText(`Could not start recording: ${DENIED_MIC_ERROR}`)).toBeTruthy()
  act(() => screen.getByRole('button', { name: 'Open System Settings' }).click())
  expect(opened).toEqual(['microphone'])
  expect(state()).toBe('idle  0')
})

test('on Windows the button opens Settings; where no page exists there is none', async () => {
  os('win32')
  setup()
  act(() => control.start({ ...REQUEST, micDeviceId: DENIED_MIC }))
  expect(await screen.findByRole('button', { name: 'Open Settings' })).toBeTruthy()
  dismissAllToasts()
  os('linux')
  act(() => control.start({ ...REQUEST, micDeviceId: DENIED_MIC }))
  expect(await screen.findByText(`Could not start recording: ${DENIED_MIC_ERROR}`)).toBeTruthy()
  expect(screen.queryByRole('button', { name: /Open/ })).toBeNull()
})

test('another start error has no button', async () => {
  os('darwin')
  setup()
  act(() => control.start({ ...REQUEST, systemSourceId: BROKEN_SOURCE }))
  expect(await screen.findByText(`Could not start recording: ${BROKEN_SOURCE_ERROR}`)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Open System Settings' })).toBeNull()
})

test('on macOS a start with the microphone that takes a while asks to answer the prompt', async () => {
  os('darwin')
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const client = createFixtureClient()
  let started!: () => void
  const ready = new Promise<void>(resolve => { started = resolve })
  const startRecording = client.startRecording
  client.startRecording = async request => { await ready; return startRecording(request) }
  setup(client)
  act(() => control.start(REQUEST))
  await act(async () => { vi.advanceTimersByTime(1500) })
  expect(control.micPrompt).toBe(false)
  expect(screen.queryByText(HINT)).toBeNull()
  await act(async () => { vi.advanceTimersByTime(1000) })
  expect(control.micPrompt).toBe(true)
  // The page of the recording is not open yet: the hint is a toast too.
  expect(await screen.findByText(HINT)).toBeTruthy()
  await act(async () => started())
  await waitFor(() => expect(state()).toBe('live Standup 0'))
  expect(control.micPrompt).toBe(false)
  await waitFor(() => expect(screen.queryByText(HINT)).toBeNull())
})

test('the hint goes when the start is refused, and the refusal stays', async () => {
  os('darwin')
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const client = createFixtureClient()
  let refuse!: () => void
  const refused = new Promise<void>(resolve => { refuse = resolve })
  const startRecording = client.startRecording
  client.startRecording = async request => { await refused; return startRecording(request) }
  setup(client)
  act(() => control.start({ ...REQUEST, micDeviceId: DENIED_MIC }))
  await act(async () => { vi.advanceTimersByTime(2500) })
  expect(await screen.findByText(HINT)).toBeTruthy()
  await act(async () => refuse())
  expect(await screen.findByText(`Could not start recording: ${DENIED_MIC_ERROR}`)).toBeTruthy()
  await waitFor(() => expect(screen.queryByText(HINT)).toBeNull())
})

test('no prompt to answer without the microphone, or off macOS', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  for (const [platform, mic] of [['darwin', false], ['linux', true], ['win32', true]] as const) {
    os(platform)
    const client = createFixtureClient()
    client.startRecording = () => new Promise(() => {})
    const { unmount } = render(<ApiProvider client={client}><OverlayProvider><RecordingProvider><Probe /></RecordingProvider></OverlayProvider></ApiProvider>)
    act(() => control.start({ ...REQUEST, mic }))
    await act(async () => { vi.advanceTimersByTime(5000) })
    expect(control.micPrompt, platform).toBe(false)
    expect(screen.queryByText(HINT), platform).toBeNull()
    unmount()
  }
})

test('a Stop the backend refuses says why and the recording goes on', async () => {
  setup(createFixtureClient({ overrides: { stopRecording: () => Promise.reject(new Error('No recording is in progress')) } }))
  act(() => control.start(REQUEST))
  await waitFor(() => expect(state()).toBe('live Standup 0'))
  act(() => control.stop())
  expect(await screen.findByText('Recording error: No recording is in progress')).toBeTruthy()
  expect(state()).toBe('live Standup 0')
})


// ── Sources while recording ──────────────────────────────────────────────────

async function live(client = createFixtureClient()) {
  resetMemorySettings()
  setup(client)
  act(() => control.start(REQUEST))
  await waitFor(() => expect(state()).toBe('live Standup 0'))
  return client
}

test('muting a source shows at once, pending until the backend has it', async () => {
  const client = createFixtureClient()
  let answer!: () => void
  const held = new Promise<void>(resolve => { answer = resolve })
  const setRecordingSource = client.setRecordingSource
  client.setRecordingSource = async (kind, change) => { await held; return setRecordingSource(kind, change) }
  await live(client)
  expect(control.sources.mic).toMatchObject({ on: true, pending: false })
  act(() => control.setSource('mic', { on: false }))
  expect(control.sources.mic).toMatchObject({ on: false, pending: true })
  await act(async () => answer())
  await waitFor(() => expect(control.sources.mic).toMatchObject({ on: false, pending: false }))
  expect((await client.getQueue()).recording?.mic.on).toBe(false)
})

test('clicks while the backend is busy are kept, sent in order, and the last one wins', async () => {
  const client = createFixtureClient()
  const releases: (() => void)[] = []
  const sent: unknown[] = []
  const setRecordingSource = client.setRecordingSource
  client.setRecordingSource = async (kind, change) => {
    sent.push(change)
    await new Promise<void>(resolve => releases.push(resolve))
    return setRecordingSource(kind, change)
  }
  await live(client)
  act(() => control.setSource('mic', { on: false }))
  act(() => control.setSource('mic', { on: true }))
  act(() => control.setSource('mic', { on: false }))
  expect(control.sources.mic.on).toBe(false)
  expect(sent).toEqual([{ on: false }])
  await act(async () => releases[0]())
  await waitFor(() => expect(sent).toEqual([{ on: false }, { on: false }]))
  await act(async () => releases[1]())
  await waitFor(() => expect(control.sources.mic).toMatchObject({ on: false, pending: false }))
  expect((await client.getQueue()).recording?.mic.on).toBe(false)
})

test('a source that cannot start says why and stays off while the recording goes on', async () => {
  await live()
  act(() => control.setSource('mic', { on: false }))
  await waitFor(() => expect(control.sources.mic.on).toBe(false))
  act(() => control.setSource('mic', { device: BROKEN_MIC }))
  await waitFor(() => expect(control.sources.mic.device).toBe(BROKEN_MIC))
  act(() => control.setSource('mic', { on: true }))
  expect(await screen.findByText(`Could not turn on the microphone: ${BROKEN_MIC_ERROR}`)).toBeTruthy()
  expect(control.sources.mic).toMatchObject({ on: false, pending: false })
  expect(state()).toBe('live Standup 0')
})

test('a microphone refused while recording says so, with the button, and the recording goes on', async () => {
  const opened = os('darwin')
  await live()
  act(() => control.setSource('mic', { device: DENIED_MIC }))
  expect(await screen.findByText(`Could not switch the microphone: ${DENIED_MIC_ERROR}`)).toBeTruthy()
  act(() => screen.getByRole('button', { name: 'Open System Settings' }).click())
  expect(opened).toEqual(['microphone'])
  await waitFor(() => expect(control.sources.mic).toMatchObject({ on: false, pending: false }))
  expect(state()).toBe('live Standup 0')
})

test('a device chosen while recording is saved as the one to record with next time', async () => {
  await live()
  act(() => control.setSource('mic', { device: 'alsa_input.maono' }))
  await waitFor(() => expect(control.sources.mic.device).toBe('alsa_input.maono'))
  expect(settingsStore().current()?.recordingMicDevice).toBe('alsa_input.maono')
  act(() => control.setSource('system', { device: 'alsa_output.headphones.monitor' }))
  await waitFor(() => expect(settingsStore().current()?.recordingSystemDevice).toBe('alsa_output.headphones.monitor'))
  act(() => control.setSource('mic', { device: null }))
  await waitFor(() => expect(settingsStore().current()?.recordingMicDevice).toBeNull())
})

test('without a recording the sources are off and nothing is asked', async () => {
  const client = createFixtureClient()
  const spy = vi.spyOn(client, 'setRecordingSource')
  setup(client)
  expect(control.sources.mic).toEqual({ on: false, device: null, available: true, pending: false })
  act(() => control.setSource('mic', { on: false }))
  expect(spy).not.toHaveBeenCalled()
})

// ── Live text ────────────────────────────────────────────────────────────────

test('without live text in Settings the recording starts without it', async () => {
  resetMemorySettings()
  const client = createFixtureClient()
  const startRecording = vi.spyOn(client, 'startRecording')
  setup(client)
  await act(() => settingsStore().read())
  act(() => control.start(REQUEST))
  await waitFor(() => expect(state()).toBe('live Standup 0'))
  expect(startRecording.mock.calls[0][0].live_model).toBeNull()
  expect(control.live).toBeNull()
})

test('with live text on, the model of Settings goes with the start; the job and the state of the light pass show', async () => {
  resetMemorySettings()
  const client = createFixtureClient()
  const startRecording = vi.spyOn(client, 'startRecording')
  setup(client)
  await act(() => settingsStore().patch({ liveTranscription: true, liveTranscriptionModel: 'small' }))
  act(() => control.start(REQUEST))
  await waitFor(() => expect(state()).toBe('live Standup 0'))
  expect(startRecording.mock.calls[0][0].live_model).toBe('small')
  const recording = (await client.getQueue()).recording!
  expect(control.jobId).toBe(recording.job_id)
  expect(control.live).toEqual(recording.live)
  expect(control.live?.state).toBe('on')
})

test('a live model not downloaded leaves the recording going without live text', async () => {
  resetMemorySettings()
  setup()
  await act(() => settingsStore().patch({ liveTranscription: true, liveTranscriptionModel: 'base' }))
  act(() => control.start(REQUEST))
  await waitFor(() => expect(state()).toBe('live Standup 0'))
  expect(control.live?.state).toBe('model_missing')
})

test('a recording started here is told apart from one started elsewhere', async () => {
  const client = createFixtureClient()
  await client.startRecording({ mic: true, mic_device: null, system: false, system_source: null, title: 'Elsewhere', whisper_model: null, language: null })
  setup(client)
  await waitFor(() => expect(state()).toBe('live Elsewhere 0'))
  expect(control.startedHere).toBeNull()
  act(() => control.stop())
  await waitFor(() => expect(state()).toBe('idle  0'))
  act(() => control.start(REQUEST))
  await waitFor(() => expect(state()).toBe('live Standup 0'))
  expect(control.startedHere).toBe(control.jobId)
})
