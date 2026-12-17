import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { expect, test, vi } from 'vitest'
import { ApiProvider } from '../../api/ApiProvider'
import { ApiError } from '../../api/client'
import { QUEUE_JOB, queueSnapshot } from '../../api/fixtures/data'
import { createFixtureClient, type FixtureOptions } from '../../api/fixtures/fixture-client'
import { useQueueEventsSync } from '../../api/queries'
import type { QueueJob, QueueSnapshot, TranscriptListItem } from '../../api/types'
import { Sidebar, type SidebarSection } from '../../components/Sidebar/Sidebar'
import { Toaster } from '../../components/Toast/Toast'
import { OverlayProvider } from '../../OverlayProvider'
import { placeJobs, type RecordingSection } from '../Editor/recordings'
import { JOB_DRAG_TYPE, useQueueRows } from './queue-rows'

const job = (id: string, changes: Partial<QueueJob> = {}): QueueJob => ({
  ...QUEUE_JOB, id, title: `Job ${id}`, audio_path: `/data/recordings/sonorus-import-${id}.wav`, whisper_model: 'small', ...changes,
})
const recording = (id: number, title: string, created_at = '2026-10-05T09:00:00'): TranscriptListItem => ({
  id, title, created_at, speakers: [], status: 'done', opened: true, has_note: false, edited_segments: 0, diarized: true, has_speech: true, language: 'en', section: '', duration: '',
})
const QUEUE = queueSnapshot({
  running_job_id: 'a',
  step: 'Transcribing audio…',
  jobs: [job('a', { status: 'running' }), job('b'), job('c', { status: 'failed', error: 'Failed to load audio: invalid data' })],
})

// The list as EditorScreen puts it together: the jobs among the sections of recordings,
// selected among themselves.
function Synced({ onSelectJob, recordings = [] }: { onSelectJob?: (id: string) => void; recordings?: RecordingSection[] }) {
  useQueueEventsSync()
  const [selected, setSelected] = useState<string[] | null>(null)
  const queueRows = useQueueRows({ selectedJobId: 'b', onSelectJob })
  const sections: SidebarSection[] = placeJobs(recordings, queueRows.jobs).map(({ title, rows }) => ({
    title,
    rows: rows.map(row => (row.kind === 'job'
      ? { kind: 'slot' as const, key: row.job.id, selectable: true, row: state => queueRows.rowOf(row.job, state) }
      : { id: row.item.id, title: row.item.title, speakers: [], isNew: false })),
  }))
  return <><Sidebar sections={sections} currentSlotKey="b" selectedSlotKeys={selected ?? undefined} onSlotSelectionChange={setSelected} />{queueRows.dialogs}</>
}

async function setup(snapshot: QueueSnapshot = QUEUE, options: FixtureOptions = {}, onSelectJob?: (id: string) => void, recordings?: RecordingSection[]) {
  const client = createFixtureClient(options)
  client.playEvents({ steps: [{ afterMs: 0, event: snapshot }] })
  await vi.waitFor(async () => expect((await client.getQueue()).jobs).toHaveLength(snapshot.jobs.length))
  const view = render(<ApiProvider client={client}><OverlayProvider><Synced onSelectJob={onSelectJob} recordings={recordings} /><Toaster /></OverlayProvider></ApiProvider>)
  // Every job has its row, with its More button.
  if (snapshot.jobs.length) await waitFor(() => expect(screen.getAllByRole('button', { name: 'More' })).toHaveLength(snapshot.jobs.length))
  return { client, ...view }
}

const queue = () => screen.getByRole('region', { name: 'This week' })
// The row's own button, and the li around the row and its buttons.
const rowButton = (title: string) => within(queue()).getByRole('button', { name: new RegExp(`(^| )${title}$`) })
const row = (title: string) => rowButton(title).closest('li')!
const rowRoot = (title: string) => rowButton(title).parentElement!
const order = () => within(queue()).getAllByRole('listitem').map(item => item.querySelector('button')!.textContent)
const menu = async (title: string) => {
  await userEvent.click(within(row(title)).getByRole('button', { name: 'More' }))
  return screen.findByRole('menu')
}

test('shows nothing while the queue is empty', async () => {
  await setup(queueSnapshot())
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(screen.queryByRole('region', { name: 'This week' })).toBeNull()
  expect(screen.queryByRole('listitem')).toBeNull()
})

test('new files stand at the top of This week, with no header or button of the queue', async () => {
  await setup(QUEUE, {}, undefined, [{ title: 'This week', items: [recording(1, 'Design review')] }])
  expect(order()).toEqual(['Job a', 'Job b', 'Job c', 'Design review'])
  expect(screen.queryByText('Queue')).toBeNull()
  expect(screen.queryByRole('img', { name: /Paused/ })).toBeNull()
})

test('a paused queue has a grey dot on the job whose turn it is, and only there', async () => {
  const paused = queueSnapshot({ paused: true, paused_by_recording: false, jobs: [job('c', { status: 'failed' }), job('a'), job('b')] })
  await setup(paused)
  within(row('Job a')).getByRole('img', { name: 'Paused' })
  expect(screen.getAllByRole('img', { name: 'Paused' })).toHaveLength(1)
})

test('the rows say which job runs, waits or failed; the picked one is current', async () => {
  await setup()
  within(row('Job a')).getByRole('img', { name: 'Transcribing' })
  within(row('Job c')).getByRole('img', { name: 'Failed' })
  within(row('Job b')).getByRole('img', { name: 'Waiting' })
  expect(rowButton('Job b').getAttribute('aria-current')).toBe('true')
})

test('a click on a row picks its job', async () => {
  const onSelectJob = vi.fn()
  await setup(QUEUE, {}, onSelectJob)
  await userEvent.click(rowButton('Job c'))
  expect(onSelectJob).toHaveBeenCalledWith('c')
})

test('a failed row has Retry, which puts the job back at the end, waiting', async () => {
  await setup()
  expect(within(row('Job b')).queryByRole('button', { name: 'Retry' })).toBeNull()
  await userEvent.click(within(row('Job c')).getByRole('button', { name: 'Retry' }))
  await waitFor(() => expect(within(row('Job c')).queryByRole('img', { name: 'Failed' })).toBeNull())
})

test('the menu: Pause queue first, then the settings (not for the running job), then Remove', async () => {
  await setup()
  const running = await menu('Job a')
  expect(within(running).getAllByRole('menuitem').map(item => item.textContent?.trim())).toEqual(['Pause queue', 'Remove from queue'])
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
  const waiting = await menu('Job b')
  expect(within(waiting).getAllByRole('menuitem').map(item => item.textContent?.trim())).toEqual(['Pause queue', 'Transcription settings', 'Remove from queue'])
})

test('a right click on a row opens the same menu', async () => {
  await setup()
  fireEvent.contextMenu(rowButton('Job b'))
  const opened = await screen.findByRole('menu')
  expect(within(opened).getAllByRole('menuitem').map(item => item.textContent?.trim())).toEqual(['Pause queue', 'Transcription settings', 'Remove from queue'])
  expect(within(row('Job b')).getByRole('button', { name: 'More' }).getAttribute('aria-expanded')).toBe('true')
})

test('Pause queue stops the running job, which gets the Paused dot; Resume queue starts it', async () => {
  await setup()
  await userEvent.click(within(await menu('Job b')).getByRole('menuitem', { name: 'Pause queue' }))
  await waitFor(() => within(row('Job a')).getByRole('img', { name: 'Paused' }))
  expect(within(row('Job a')).queryByRole('img', { name: 'Transcribing' })).toBeNull()
  await userEvent.click(within(await menu('Job b')).getByRole('menuitem', { name: 'Resume queue' }))
  await waitFor(() => expect(screen.queryByRole('img', { name: 'Paused' })).toBeNull())
})

test('a refusal is a toast with its text, and the queue stays', async () => {
  await setup(QUEUE, { overrides: { pauseQueue: () => Promise.reject(new ApiError(500, 'Queue is busy')) } })
  await userEvent.click(within(await menu('Job b')).getByRole('menuitem', { name: 'Pause queue' }))
  await screen.findAllByText('Queue is busy')
  expect(screen.queryByRole('img', { name: 'Paused' })).toBeNull()
})

test('Transcription settings opens the job settings dialog', async () => {
  await setup()
  await userEvent.click(within(await menu('Job b')).getByRole('menuitem', { name: 'Transcription settings' }))
  const dialog = await screen.findByRole('dialog', { name: 'Transcription settings' })
  expect((within(dialog).getByRole('textbox', { name: 'Title' }) as HTMLInputElement).value).toBe('Job b')
})

test('Remove from queue asks first; an import keeps the original', async () => {
  const { client } = await setup()
  const remove = vi.spyOn(client, 'deleteQueueJob')
  await userEvent.click(within(await menu('Job b')).getByRole('menuitem', { name: 'Remove from queue' }))
  const dialog = await screen.findByRole('alertdialog', { name: 'Remove "Job b" from the queue?' })
  expect(dialog.textContent).toMatch(/original file is kept/)
  await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Cancel' })))
  await userEvent.click(within(dialog).getByRole('button', { name: 'Remove' }))
  await waitFor(() => expect(order()).toEqual(['Job a', 'Job c']))
  expect(remove).toHaveBeenCalledWith('b')
})

const ctrl = navigator.platform.match(/mac/i) ? 'Meta' : 'Control'
const pickAlso = async (...titles: string[]) => {
  const user = userEvent.setup()
  await user.keyboard(`{${ctrl}>}`)
  for (const title of titles) await user.click(rowButton(title))
  await user.keyboard(`{/${ctrl}}`)
}

test('selected jobs are pressed; the open one stays current', async () => {
  await setup()
  expect(rowButton('Job b').getAttribute('aria-pressed')).toBe('true')
  await pickAlso('Job c', 'Job b')
  expect(rowButton('Job c').getAttribute('aria-pressed')).toBe('true')
  expect(rowButton('Job b').getAttribute('aria-pressed')).toBe('false')
  expect(rowButton('Job b').getAttribute('aria-current')).toBe('true')
})

test('the menu of a job among several selected is for all of them; settings are for one only', async () => {
  await setup()
  await pickAlso('Job a', 'Job c')
  const opened = await menu('Job c')
  expect(within(opened).getAllByRole('menuitem').map(item => item.textContent?.trim())).toEqual(['Pause queue', 'Transcription settings', 'Remove 3 from queue'])
  expect(within(opened).getByRole('menuitem', { name: 'Transcription settings' }).getAttribute('aria-disabled')).toBe('true')
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
  // A right click on one of them opens the same.
  fireEvent.contextMenu(rowButton('Job a'))
  expect(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Remove 3 from queue' })).toBeTruthy()
})

test('Remove N from queue asks once and removes them all in one request, the running one too', async () => {
  const { client } = await setup()
  const removeOne = vi.spyOn(client, 'deleteQueueJob')
  const remove = vi.spyOn(client, 'deleteQueueJobs')
  await pickAlso('Job a')
  await userEvent.click(within(await menu('Job a')).getByRole('menuitem', { name: 'Remove 2 from queue' }))
  const dialog = await screen.findByRole('alertdialog', { name: 'Remove 2 jobs from the queue?' })
  expect(dialog.textContent).toMatch(/transcription in progress stops/)
  expect(dialog.textContent).toMatch(/original files are kept/)
  await userEvent.click(within(dialog).getByRole('button', { name: 'Remove' }))
  await waitFor(() => expect(order()).toEqual(['Job c']))
  expect(remove).toHaveBeenCalledWith(['a', 'b'])
  expect(removeOne).not.toHaveBeenCalled()
})

test('a refused removal of several is one toast, and the jobs stay', async () => {
  await setup(QUEUE, { overrides: { deleteQueueJobs: () => Promise.reject(new ApiError(500, 'Disk is full')) } })
  await pickAlso('Job c')
  await userEvent.click(within(await menu('Job c')).getByRole('menuitem', { name: 'Remove 2 from queue' }))
  await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Remove' }))
  await screen.findAllByText('Could not remove: Disk is full')
  expect(order()).toEqual(['Job a', 'Job b', 'Job c'])
})

test('Cancel keeps the job', async () => {
  const { client } = await setup()
  const remove = vi.spyOn(client, 'deleteQueueJob')
  await userEvent.click(within(await menu('Job b')).getByRole('menuitem', { name: 'Remove from queue' }))
  await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel' }))
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  expect(remove).not.toHaveBeenCalled()
})

test('deleting the last job takes its row away and lets the dialog close', async () => {
  await setup(queueSnapshot({ jobs: [job('a')] }))
  await userEvent.click(within(await menu('Job a')).getByRole('menuitem', { name: 'Remove from queue' }))
  await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Remove' }))
  await waitFor(() => expect(screen.queryByRole('region', { name: 'This week' })).toBeNull())
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
})

test('Alt+Up and Alt+Down move the focused row a step and keep the focus on it', async () => {
  const { client } = await setup()
  const reorder = vi.spyOn(client, 'reorderQueue')
  expect(rowButton('Job c').getAttribute('aria-keyshortcuts')).toBe('Alt+ArrowUp Alt+ArrowDown')
  rowButton('Job c').focus()
  await userEvent.keyboard('{Alt>}{ArrowUp}{/Alt}')
  await waitFor(() => expect(reorder).toHaveBeenLastCalledWith(['a', 'c', 'b']))
  await waitFor(() => expect(order()[1]).toBe('Job c'))
  await waitFor(() => expect(document.activeElement).toBe(rowButton('Job c')))
  await userEvent.keyboard('{Alt>}{ArrowUp}{/Alt}')
  await waitFor(() => expect(order()[0]).toBe('Job c'))
  await userEvent.keyboard('{Alt>}{ArrowUp}{/Alt}')
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(reorder).toHaveBeenCalledTimes(2)
  await userEvent.keyboard('{Alt>}{ArrowDown}{/Alt}')
  await waitFor(() => expect(order()[1]).toBe('Job c'))
})

test('arrows without Alt, or on a button at the end of the row, do not move it', async () => {
  const { client } = await setup()
  const reorder = vi.spyOn(client, 'reorderQueue')
  rowButton('Job b').focus()
  await userEvent.keyboard('{ArrowUp}')
  within(row('Job b')).getByRole('button', { name: 'More' }).focus()
  await userEvent.keyboard('{Alt>}{ArrowUp}{/Alt}')
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(reorder).not.toHaveBeenCalled()
})

// jsdom has no layout and gives drag events no pointer position, so every drop
// lands after the row under it.
const dataTransfer = () => {
  const data = new Map<string, string>()
  return {
    get types() { return [...data.keys()] },
    setData: (type: string, value: string) => data.set(type, value),
    getData: (type: string) => data.get(type) ?? '',
    effectAllowed: 'all',
    dropEffect: 'none',
  }
}

test('dropping a row after another sends the new order', async () => {
  const { client } = await setup()
  const reorder = vi.spyOn(client, 'reorderQueue')
  const transfer = dataTransfer()
  fireEvent.dragStart(rowRoot('Job a'), { dataTransfer: transfer })
  fireEvent.dragOver(rowRoot('Job c'), { dataTransfer: transfer, clientY: 10 })
  expect(rowRoot('Job c').querySelector('[data-place="after"]')).not.toBeNull()
  fireEvent.drop(rowRoot('Job c'), { dataTransfer: transfer, clientY: 10 })
  fireEvent.dragEnd(rowRoot('Job a'), { dataTransfer: transfer })
  await waitFor(() => expect(reorder).toHaveBeenCalledWith(['b', 'c', 'a']))
  await waitFor(() => expect(order()).toEqual(['Job b', 'Job c', 'Job a']))
})

// A reorder the backend has not answered yet, answered by the test.
function pendingReorder() {
  const calls: { resolve: (snapshot: QueueSnapshot) => void; reject: (error: Error) => void }[] = []
  const reorderQueue = () => new Promise<QueueSnapshot>((resolve, reject) => { calls.push({ resolve, reject }) })
  return { calls, overrides: { reorderQueue } }
}

const dropAfter = (dragged: string, target: string) => {
  const transfer = dataTransfer()
  fireEvent.dragStart(rowRoot(dragged), { dataTransfer: transfer })
  fireEvent.dragOver(rowRoot(target), { dataTransfer: transfer, clientY: 10 })
  fireEvent.drop(rowRoot(target), { dataTransfer: transfer, clientY: 10 })
  fireEvent.dragEnd(rowRoot(dragged), { dataTransfer: transfer })
}

test('a dropped row stays where it was dropped until the backend answers, snapshots meanwhile too', async () => {
  const pending = pendingReorder()
  const { client } = await setup(QUEUE, { overrides: pending.overrides })
  dropAfter('Job a', 'Job c')
  expect(order()).toEqual(['Job b', 'Job c', 'Job a'])
  act(() => { client.playEvents({ steps: [{ afterMs: 0, event: { ...QUEUE, step: 'Finding speakers…' } }] }) })
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(order()).toEqual(['Job b', 'Job c', 'Job a'])
  const reordered = { ...QUEUE, jobs: [QUEUE.jobs[1], QUEUE.jobs[2], QUEUE.jobs[0]] }
  await act(async () => { pending.calls[0].resolve(reordered) })
  expect(order()).toEqual(['Job b', 'Job c', 'Job a'])
})

test('a refused order goes back at once and says why', async () => {
  const pending = pendingReorder()
  await setup(QUEUE, { overrides: pending.overrides })
  rowButton('Job c').focus()
  await userEvent.keyboard('{Alt>}{ArrowUp}{/Alt}')
  expect(order()).toEqual(['Job a', 'Job c', 'Job b'])
  await act(async () => { pending.calls[0].reject(new ApiError(409, 'The queue changed')) })
  expect(order()).toEqual(['Job a', 'Job b', 'Job c'])
  await screen.findAllByText('The queue changed')
})

test('while a row is dragged, new snapshots wait until the drop', async () => {
  const { client } = await setup()
  const transfer = dataTransfer()
  fireEvent.dragStart(rowRoot('Job b'), { dataTransfer: transfer })
  act(() => { client.playEvents({ steps: [{ afterMs: 0, event: { ...QUEUE, jobs: QUEUE.jobs.slice(1) } }] }) })
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(order()).toHaveLength(3)
  fireEvent.dragEnd(rowRoot('Job b'), { dataTransfer: transfer })
  await waitFor(() => expect(order()).toHaveLength(2))
})

test('a drag that carries files is not a row\'s', async () => {
  const { client } = await setup()
  const reorder = vi.spyOn(client, 'reorderQueue')
  const files = { types: ['Files'], getData: () => '', dropEffect: 'none' }
  fireEvent.dragOver(rowRoot('Job c'), { dataTransfer: files, clientY: 10 })
  fireEvent.drop(rowRoot('Job c'), { dataTransfer: files, clientY: 10 })
  expect(rowRoot('Job c').querySelector('[data-place]')).toBeNull()
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(reorder).not.toHaveBeenCalled()
  expect(JOB_DRAG_TYPE).not.toBe('Files')
})

test('the running job says about how long it has left, once that can be told', async () => {
  const { client } = await setup()
  expect(within(rowRoot('Job a')).queryByText(/min/)).toBeNull()
  act(() => {
    client.playEvents({ steps: [{ afterMs: 0, event: { ...QUEUE, progress: { fraction: 0.4, elapsed: 120, remaining: 185 } } }] })
  })
  expect(await within(rowRoot('Job a')).findByText('3 min')).toBeTruthy()
  expect(within(rowRoot('Job b')).queryByText(/min/)).toBeNull()
  // Said with its state, so the row's name still ends with its title.
  expect(within(rowButton('Job a')).getByRole('img', { name: 'Transcribing, about 3 min left' })).toBeTruthy()
})

// ── A job over a finished recording ───────────────────────────────────────────

const AGAIN = queueSnapshot({
  jobs: [job('a'), job('x', { kind: 'transcribe_again', transcript_id: 9003, title: 'Old call' }), job('b')],
})
const LISTED: RecordingSection[] = [
  { title: 'This week', items: [recording(1, 'Design review')] },
  { title: 'Earlier', items: [recording(2, 'Planning'), recording(9003, 'Old call', '2026-09-01T09:00:00')] },
]

test('a job over a finished recording stands in the recording\'s place', async () => {
  await setup(AGAIN, {}, undefined, LISTED)
  const earlier = screen.getByRole('region', { name: 'Earlier' })
  expect(within(earlier).getAllByRole('listitem').map(item => item.querySelector('button')!.textContent)).toEqual(['Planning', 'Old call'])
  within(earlier).getByRole('img', { name: 'Waiting' })
  expect(order()).toEqual(['Job a', 'Job b', 'Design review'])
})

test('it does not move from the list, and the others step over it', async () => {
  const { client } = await setup(AGAIN, {}, undefined, LISTED)
  const reorder = vi.spyOn(client, 'reorderQueue')
  const again = within(screen.getByRole('region', { name: 'Earlier' })).getByRole('button', { name: /Old call$/ })
  expect(again.getAttribute('aria-keyshortcuts')).toBeNull()
  expect(again.parentElement!.getAttribute('draggable')).toBeNull()
  again.focus()
  await userEvent.keyboard('{Alt>}{ArrowUp}{/Alt}')
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(reorder).not.toHaveBeenCalled()
  rowButton('Job b').focus()
  await userEvent.keyboard('{Alt>}{ArrowUp}{/Alt}')
  await waitFor(() => expect(reorder).toHaveBeenLastCalledWith(['b', 'a', 'x']))
})
