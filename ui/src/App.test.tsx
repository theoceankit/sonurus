import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { ApiProvider } from './api/ApiProvider'
import { QUEUE_JOB, queueSnapshot } from './api/fixtures/data'
import { EVENT_SCRIPTS } from './api/fixtures/event-scripts'
import { createFixtureClient } from './api/fixtures/fixture-client'
import { createMockElectronAPI } from './platform/electron-api-mock'
import { App } from './App'
import { OverlayProvider } from './OverlayProvider'
import { toasts } from './test-queries'

// The toasts, and the rows open, found inside their own part of the app: a role
// query over the whole app costs a quarter of a second in jsdom, too much to poll
// with (development.md, Tests of a whole screen).
const currentRows = () => [...document.querySelectorAll('button[aria-current="true"]')]

test('says so while the backend is away, and stops when it is back', async () => {
  const client = createFixtureClient()
  render(<ApiProvider client={client}><OverlayProvider><App /></OverlayProvider></ApiProvider>)
  await screen.findByRole('region', { name: 'This week' })
  expect(screen.queryByText('Backend is not responding')).toBeNull()
  act(() => client.setConnected(false))
  expect(await screen.findByText('Backend is not responding')).toBeTruthy()
  expect(screen.getByRole('region', { name: 'This week' })).toBeTruthy()
  act(() => client.setConnected(true))
  await waitFor(() => expect(screen.queryByText('Backend is not responding')).toBeNull())
})

test('a finished job is a toast whose Open opens the recording; the list shows the job meanwhile', async () => {
  const client = createFixtureClient()
  render(<ApiProvider client={client}><OverlayProvider><App /></OverlayProvider></ApiProvider>)
  await screen.findByRole('region', { name: 'This week' })
  act(() => { client.playEvents({ ...EVENT_SCRIPTS.transcribing, steps: EVENT_SCRIPTS.transcribing.steps.map(s => ({ ...s, afterMs: 10 })) }) })
  const queue = await screen.findByRole('region', { name: 'This week' })
  expect(await within(queue).findByRole('button', { name: /Planning call$/ })).toBeTruthy()
  const open = await toasts().findByRole('button', { name: 'Open' })
  expect(screen.getAllByText('"Planning call" is ready').length).toBeGreaterThan(0)
  await waitFor(() => expect(within(screen.getByLabelText('Recordings')).queryByRole('button', { name: /^Transcribing Planning call/ })).toBeNull())
  await userEvent.click(open)
  await waitFor(() => expect(currentRows().map(button => button.textContent).join()).toMatch(/^Planning call/))
})

test('the toast of a finished job goes once its recording is no longer in the list', async () => {
  const client = createFixtureClient()
  render(<ApiProvider client={client}><OverlayProvider><App /></OverlayProvider></ApiProvider>)
  await screen.findByRole('region', { name: 'This week' })
  const [recording] = await client.listTranscripts()
  act(() => {
    client.playEvents({ steps: [{ afterMs: 0, event: { type: 'job_done', job_id: 'x', title: recording.title, transcript_id: recording.id } }] })
  })
  await toasts().findByRole('button', { name: 'Open' })
  // Deleted elsewhere, such as by Delete all data; the list learns of it on its next refresh.
  await client.deleteTranscripts([recording.id])
  act(() => client.setConnected(false))
  act(() => client.setConnected(true))
  await waitFor(() => expect(toasts().queryByRole('button', { name: 'Open' })).toBeNull())
})

test('a failed job is an error toast; one on a missing alignment model opens its dialog instead', async () => {
  const client = createFixtureClient()
  render(<ApiProvider client={client}><OverlayProvider><App /></OverlayProvider></ApiProvider>)
  await screen.findByRole('region', { name: 'This week' })
  act(() => {
    client.playEvents({ steps: [{ afterMs: 0, event: { type: 'job_failed', job_id: 'x', title: 'Old call', error: 'Failed to load audio', error_code: null, error_language: null } }] })
  })
  expect((await screen.findAllByText('Transcription failed: "Old call"')).length).toBeGreaterThan(0)
  act(() => { client.playEvents({ ...EVENT_SCRIPTS.failed, steps: EVENT_SCRIPTS.failed.steps.map(s => ({ ...s, afterMs: 0 })) }) })
  await screen.findByRole('dialog')
  expect(screen.queryByText('Transcription failed: "Planning call"')).toBeNull()
})

test('a job picked in the list takes the centre; a recording picked in the list brings it back', async () => {
  const client = createFixtureClient()
  render(<ApiProvider client={client}><OverlayProvider><App /></OverlayProvider></ApiProvider>)
  await screen.findByRole('region', { name: 'This week' })
  act(() => {
    client.playEvents({ steps: [{ afterMs: 0, event: queueSnapshot({
      jobs: [{ ...QUEUE_JOB, id: 'f', title: 'Old call', status: 'failed', error: 'Failed to load audio: invalid data\n  more of the log' }],
    }) }] })
  })
  const queue = await screen.findByRole('region', { name: 'This week' })
  await userEvent.click(await within(queue).findByRole('button', { name: /Old call$/ }))
  const centre = screen.getByRole('main', { name: 'Transcript' })
  await within(centre).findByRole('heading', { name: 'Old call' })
  expect(within(centre).getByText('Transcription failed')).toBeTruthy()
  expect(within(centre).queryByText(/more of the log/)).toBeNull()
  await userEvent.click(within(centre).getByRole('button', { name: 'Show log' }))
  expect(await within(centre).findByText(/more of the log/)).toBeTruthy()
  expect(currentRows()).toHaveLength(1)

  // Retried, it waits: the centre follows it.
  await userEvent.click(within(centre).getByRole('button', { name: 'Retry' }))
  await within(centre).findByText('Waiting in the queue')

  // The first recording of the week, below the job.
  await userEvent.click(within(screen.getByRole('region', { name: 'This week' })).getAllByRole('button').find(button => button.hasAttribute('aria-pressed') && !button.closest('li')?.querySelector('[data-row-actions]'))!)
  await waitFor(() => expect(within(centre).queryByRole('heading', { name: 'Old call' })).toBeNull())

  // Deleted while picked, the job leaves the centre too.
  await userEvent.click(await within(queue).findByRole('button', { name: /Old call$/ }))
  await within(centre).findByRole('heading', { name: 'Old call' })
  act(() => { client.playEvents({ steps: [{ afterMs: 0, event: queueSnapshot() }] }) })
  await waitFor(() => expect(within(centre).queryByRole('heading', { name: 'Old call' })).toBeNull())
})

// Every call the screens make of the API, counted: none may reach the backend before
// the main process says it answers.
function countingClient() {
  const client = createFixtureClient()
  const calls: string[] = []
  const counted = new Proxy(client, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver)
      if (typeof value !== 'function') return value
      return (...args: unknown[]) => {
        calls.push(String(key))
        return value.apply(target, args)
      }
    },
  })
  return { client: counted, calls }
}

test('while the backend starts: the frame and Starting…, no request and no toast; then the data', async () => {
  let ready!: () => void
  const backendReady = new Promise<void>(resolve => { ready = resolve })
  window.electronAPI = createMockElectronAPI({ whenBackendReady: () => backendReady })
  try {
    const { client, calls } = countingClient()
    render(<ApiProvider client={client}><OverlayProvider><App /></OverlayProvider></ApiProvider>)
    expect(await screen.findByText('Starting…')).toBeTruthy()
    expect(screen.getByRole('banner')).toBeTruthy()
    expect(screen.getByRole('complementary', { name: 'Recordings' })).toBeTruthy()
    expect(screen.queryByRole('search')).toBeNull()
    expect(screen.queryByPlaceholderText(/Search/)).toBeNull()
    // Long enough for a screen to have asked, had one been there.
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(calls).toEqual([])
    expect(screen.queryByText('Backend is not responding')).toBeNull()

    act(() => ready())
    await screen.findByRole('region', { name: 'This week' })
    expect(screen.queryByText('Starting…')).toBeNull()
    expect(calls.length).toBeGreaterThan(0)
    expect(screen.queryByText('Backend is not responding')).toBeNull()
  } finally {
    delete (window as Partial<Window>).electronAPI
  }
})

test('with a bridge that is ready at once, the screens come without waiting on anything else', async () => {
  window.electronAPI = createMockElectronAPI()
  try {
    render(<ApiProvider client={createFixtureClient()}><OverlayProvider><App /></OverlayProvider></ApiProvider>)
    await screen.findByRole('region', { name: 'This week' })
  } finally {
    delete (window as Partial<Window>).electronAPI
  }
})
