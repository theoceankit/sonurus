import type { Meta, StoryObj } from '@storybook/react-vite'
import { useEffect, type ComponentType } from 'react'
import { useApi } from '../../api/ApiProvider'
import { useQueueEventsSync } from '../../api/queries'
import { QUEUE_JOB, queueSnapshot, WEEKLY_SYNC_ID } from '../../api/fixtures/data'
import { EVENT_SCRIPTS, type EventScript } from '../../api/fixtures/event-scripts'
import type { FixtureClient } from '../../api/fixtures/fixture-client'
import type { QueueJob } from '../../api/types'
import { App } from '../../App'
import { settingsStore } from '../../platform/settings'
import { RecordingProvider } from '../../recording/RecordingProvider'
import { EditorScreen } from './EditorScreen'
import styles from './EditorScreen.stories.module.css'
import { waitFor } from './story-helpers'

const size = (name: 'board' | 'minimum' | 'boundary'): Story['decorators'] => [Story => <div className={styles[name]}><Story /></div>]

const meta: Meta<typeof EditorScreen> = {
  title: 'Screens/Editor',
  component: EditorScreen,
  parameters: { layout: 'fullscreen' },
  decorators: size('board'),
}
export default meta

type Story = StoryObj<typeof EditorScreen>

// Layout and sidebar as on the boards: the size, the pinned section, the selection.
export const Board: Story = { args: { initialSelectedId: WEEKLY_SYNC_ID }, parameters: { api: { pinned: [WEEKLY_SYNC_ID, 2] } } }
export const Default: Story = {}
export const WithSpeakersOpen: Story = { args: { initialSelectedId: WEEKLY_SYNC_ID, initialSpeakersOpen: true } }
export const Minimum: Story = { decorators: size('minimum') }
export const AtTheBoundary: Story = { decorators: size('boundary') }
// The sidebar dragged wider by its gap. On the board the right panel keeps its own
// width and the centre gives way.
export const WiderSidebar: Story = {
  args: { initialSelectedId: WEEKLY_SYNC_ID },
  beforeEach: async () => {
    await settingsStore().patch({ sidebarWidth: 380 })
    return () => { void settingsStore().patch({ sidebarWidth: null }) }
  },
}
export const Loading: Story = { parameters: { api: { scenario: 'loading' } } }
export const Empty: Story = { parameters: { api: { scenario: 'empty' } } }
export const Failed: Story = { parameters: { api: { scenario: 'error' } } }
export const NoAudio: Story = { args: { initialSelectedId: WEEKLY_SYNC_ID }, parameters: { api: { noAudio: true } } }

// The whole app: what is on the screen stays, with a toast until the backend is back.
function WithBackendLost() {
  const api = useApi() as FixtureClient
  useEffect(() => {
    const lose = setTimeout(() => api.setConnected(false), 0)
    return () => clearTimeout(lose)
  }, [api])
  return <App />
}
export const BackendLost: Story = { render: () => <WithBackendLost /> }

// ── The transcription queue ────────────────────────────────────────────────────
// The whole app, with the fixtures' queue playing a script once the story opens.

function WithEvents({ script }: { script: EventScript }) {
  const api = useApi() as FixtureClient
  useEffect(() => api.playEvents(script), [api, script])
  return <App />
}

const job = (id: string, title: string, changes: Partial<QueueJob> = {}): QueueJob => ({
  ...QUEUE_JOB, id, title, audio_path: `/data/recordings/sonorus-import-${id}.mp3`, ...changes,
})

// One of each: running with its step, waiting, a live recording, an import that could not
// be read, a job stopped by a missing alignment model and one out of video memory. Every
// button works on the fixtures.
const QUEUE_NOW = queueSnapshot({
  running_job_id: 'q1',
  step: 'Transcribing audio…',
  jobs: [
    job('q1', 'Weekly product sync', { status: 'running' }),
    job('q2', 'Design review'),
    job('q3', 'Call with Mark', { audio_path: '/data/recordings/sonorus-rec-q3.webm' }),
    job('q4', 'Interview with a title long enough to be cut at the end of the card'),
    job('q5', 'Old customer call', {
      status: 'failed', error: 'Invalid data found when processing input', error_code: 'audio_unreadable',
    }),
    job('q6', 'Portuguese podcast', {
      status: 'failed', language: 'pt', error: 'Alignment model for language "pt" is not installed.',
      error_code: 'alignment_model_missing', error_language: 'pt',
    }),
    job('q7', 'Board meeting', {
      status: 'failed', error: 'CUDA out of memory. Tried to allocate 2.00 GiB', error_code: 'out_of_memory',
    }),
  ],
})
const QUEUE: EventScript = { steps: [{ afterMs: 0, event: QUEUE_NOW }] }
export const WithQueue: Story = { render: () => <WithEvents script={QUEUE} /> }

// More jobs than the sidebar's slot holds: the rows scroll under the header, with
// their own bar and a fade at the bottom; the list of recordings keeps the rest.
const LONG_QUEUE: EventScript = {
  steps: [{
    afterMs: 0,
    event: queueSnapshot({
      running_job_id: 'l1',
      step: 'Transcribing audio…',
      jobs: Array.from({ length: 12 }, (_, i) => job(`l${i + 1}`, `Recording to transcribe ${i + 1}`, i === 0 ? { status: 'running' } : {})),
    }),
  }],
}
export const WithLongQueue: Story = { render: () => <WithEvents script={LONG_QUEUE} /> }

// The same queue, paused.
const PAUSED: EventScript = {
  steps: [{
    afterMs: 0,
    event: {
      ...QUEUE_NOW,
      paused: true,
      running_job_id: null,
      step: null,
      jobs: QUEUE_NOW.jobs.map(j => (j.status === 'running' ? { ...j, status: 'waiting' } : j)),
    },
  }],
}
export const WithQueuePaused: Story = { render: () => <WithEvents script={PAUSED} /> }

// A job goes through its steps and is done: the card goes, a toast offers Open.
export const QueueTranscribing: Story = { render: () => <WithEvents script={EVENT_SCRIPTS.transcribing} /> }

// A job fails on a file it cannot read: an error toast that says so, the card stays with Retry.
const FAILED: EventScript = {
  steps: [
    ...EVENT_SCRIPTS.transcribing.steps.slice(0, 3),
    { afterMs: 1600, event: { type: 'job_failed', job_id: QUEUE_JOB.id, title: QUEUE_JOB.title, error: 'Invalid data found when processing input', error_code: 'audio_unreadable', error_language: null } },
    { afterMs: 0, event: queueSnapshot({ jobs: [{ ...QUEUE_JOB, status: 'failed', error: 'Invalid data found when processing input', error_code: 'audio_unreadable' }] }) },
  ],
}
export const QueueFailed: Story = { render: () => <WithEvents script={FAILED} /> }

// With the sidebar closed the queue is a plate in the title bar, before Speakers: the
// state and the number of jobs, a red dot for a failed one, Pause or Resume. The plate
// opens the sidebar.
const closeSidebar: Story['play'] = async ({ canvasElement }) => {
  const toggle = await waitFor(() => canvasElement.querySelector<HTMLElement>('button[aria-label="Toggle sidebar"][aria-expanded="true"]'))
  toggle.click()
}
export const QueueSidebarClosed: Story = { render: () => <WithEvents script={QUEUE} />, play: closeSidebar }
export const QueueSidebarClosedPaused: Story = { render: () => <WithEvents script={PAUSED} />, play: closeSidebar }
// Nothing left to run: how many failed, in red, and no button.
const ONLY_FAILED: EventScript = {
  steps: [{ afterMs: 0, event: queueSnapshot({ jobs: QUEUE_NOW.jobs.filter(j => j.status === 'failed') }) }],
}
export const QueueSidebarClosedOnlyFailed: Story = { render: () => <WithEvents script={ONLY_FAILED} />, play: closeSidebar }

// ── A live recording ───────────────────────────────────────────────────────────

// Recording for 12 minutes: its row above the queue, Stop under the pointer; with the
// sidebar hidden, its pill in the title bar, where the queue, paused meanwhile, gives way to it. There is no audio here, so Stop does nothing.
const recording = (phase: 'live' | 'starting' | 'stopping') => ({
  args: { initialSelectedId: WEEKLY_SYNC_ID },
  decorators: [
    (Story: ComponentType) => (
      <RecordingProvider initial={{ phase, title: '7 Nov 18:30 Meeting', startedAt: phase === 'live' ? Date.now() - 754_000 : null, jobId: null, live: null }}>
        <Story />
      </RecordingProvider>
    ),
  ],
}) as Story

export const Recording: Story = recording('live')
export const RecordingStarting: Story = recording('starting')
export const RecordingStopping: Story = recording('stopping')

// A recording above a long queue: the Recording row stays above the list, and the jobs
// scroll with the recordings.
function OverLongQueue() {
  const api = useApi() as FixtureClient
  useQueueEventsSync()
  useEffect(() => api.playEvents(LONG_QUEUE), [api])
  return <EditorScreen initialSelectedId={WEEKLY_SYNC_ID} />
}
export const RecordingWithLongQueue: Story = { ...recording('live'), render: () => <OverLongQueue /> }
