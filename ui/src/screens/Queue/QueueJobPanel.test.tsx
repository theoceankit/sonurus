import { act, render, screen, waitFor } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { ApiProvider } from '../../api/ApiProvider'
import { QUEUE_JOB, queueSnapshot } from '../../api/fixtures/data'
import { createFixtureClient } from '../../api/fixtures/fixture-client'
import { useQueueEventsSync } from '../../api/queries'
import type { QueueSnapshot } from '../../api/types'
import { OverlayProvider } from '../../OverlayProvider'
import { QueueJobPanel } from './QueueJobPanel'

const RUNNING = queueSnapshot({
  running_job_id: QUEUE_JOB.id,
  step: 'Transcribing audio…',
  progress: { fraction: 0.3, elapsed: 70, remaining: null },
  jobs: [{ ...QUEUE_JOB, status: 'running' }],
})

function Synced() {
  useQueueEventsSync()
  return <QueueJobPanel jobId={QUEUE_JOB.id} onGone={() => {}} />
}

async function setup(snapshot: QueueSnapshot = RUNNING, liveText: { start: number; end: number; text: string }[] = []) {
  const client = createFixtureClient()
  client.getJobLiveText = async () => liveText
  client.playEvents({ steps: [{ afterMs: 0, event: snapshot }] })
  await vi.waitFor(async () => expect((await client.getQueue()).running_job_id).toBe(snapshot.running_job_id))
  render(<ApiProvider client={client}><OverlayProvider><Synced /></OverlayProvider></ApiProvider>)
  await screen.findByText(snapshot.step ?? 'Waiting in the queue')
  return client
}

const text = (fragments: string[], at = 0, reset = false) => ({
  type: 'text_fragments' as const,
  owner: { job_id: QUEUE_JOB.id },
  at,
  reset,
  fragments: fragments.map((value, i) => ({ start: (at + i) * 30, end: (at + i) * 30 + 28, text: value })),
})

test('the running job says how long it has run, after its step', async () => {
  await setup()
  expect(screen.getByText('1m 10s')).toBeTruthy()
})

test('the running job counts its time on between snapshots', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    await setup()
    await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
    expect(screen.getByText('1m 13s')).toBeTruthy()
  } finally {
    vi.useRealTimers()
  }
})

test('the text so far comes in under the step, its speakers not known yet', async () => {
  const client = await setup()
  expect(screen.queryByText('Transcribing…')).toBeNull()   // nothing before the first piece
  act(() => {
    client.playEvents({ steps: [{ afterMs: 0, event: text(['Okay, let us start.']) }, { afterMs: 0, event: text(['Fine by me.'], 1) }] })
  })
  await waitFor(() => expect(document.body.textContent).toContain('Fine by me.'), { timeout: 3000 })
  expect(document.body.textContent).toContain('Okay, let us start.')
  expect(screen.getAllByRole('button', { name: 'Speaker not known yet' })).toHaveLength(2)
  expect(screen.getByText('00:30')).toBeTruthy()
  expect(screen.getByText('Transcribing…')).toBeTruthy()
})

test('once Whisper is done the text stands and only the step changes', async () => {
  const client = await setup()
  act(() => {
    client.playEvents({ steps: [{ afterMs: 0, event: text(['Okay, let us start.'], 0, true) }, { afterMs: 0, event: { ...RUNNING, step: 'Identifying speakers…' } }] })
  })
  await screen.findByText('Identifying speakers…')
  await waitFor(() => expect(document.body.textContent).toContain('Okay, let us start.'), { timeout: 3000 })
  expect(screen.queryByText('Transcribing…')).toBeNull()
})

test('a waiting job has neither time nor text', async () => {
  await setup(queueSnapshot({ jobs: [QUEUE_JOB] }))
  expect(screen.queryByText(/^\d+m \d+s$/)).toBeNull()
  expect(screen.queryByRole('button', { name: 'Speaker not known yet' })).toBeNull()
})

test('a recorded job is dated by when the recording started', async () => {
  // Local times, so the date shown does not depend on the machine's zone.
  const started = new Date(2026, 10, 3, 9, 15).toISOString()
  await setup(queueSnapshot({ jobs: [{ ...QUEUE_JOB, started_at: started, ended_at: new Date(2026, 10, 3, 10, 0).toISOString() }] }))
  expect(screen.getByText('3 Nov 2026, 09:15')).toBeTruthy()
})

test('an imported job is dated by when it was added', async () => {
  await setup(queueSnapshot({ jobs: [QUEUE_JOB] }))
  expect(screen.getByText('5 Oct 2026, 12:00')).toBeTruthy()
})

// What a live recording made of itself while it recorded, kept with its job.
const LIVE = [{ start: 0, end: 28, text: 'Live: okay, let us start.' }, { start: 30, end: 58, text: 'Live: fine by me.' }]
const withLive = (snapshot: QueueSnapshot) => ({ ...snapshot, jobs: snapshot.jobs.map(job => ({ ...job, has_live_text: true })) })

test('a recorded job waiting in the queue shows its live text', async () => {
  await setup(withLive(queueSnapshot({ jobs: [QUEUE_JOB] })), LIVE)
  await waitFor(() => expect(document.body.textContent).toContain('Live: fine by me.'))
  expect(document.body.textContent).toContain('Live: okay, let us start.')
})

test('while the full pass runs, its text comes first and the live text it has not reached follows', async () => {
  const client = await setup(withLive(RUNNING), LIVE)
  await waitFor(() => expect(document.body.textContent).toContain('Live: okay, let us start.'))
  act(() => {
    client.playEvents({ steps: [{ afterMs: 0, event: text(['Okay, let us start.'], 0, true) }] })
  })
  await waitFor(() => expect(document.body.textContent).toContain('Okay, let us start.'), { timeout: 3000 })
  expect(document.body.textContent).not.toContain('Live: okay, let us start.')
  expect(document.body.textContent).toContain('Live: fine by me.')
})
