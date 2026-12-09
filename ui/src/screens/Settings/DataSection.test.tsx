import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { ApiProvider } from '../../api/ApiProvider'
import { ApiError } from '../../api/client'
import { QUEUE_JOB, queueSnapshot } from '../../api/fixtures/data'
import { createFixtureClient, type FixtureOptions } from '../../api/fixtures/fixture-client'
import { App } from '../../App'
import { dismissAllToasts } from '../../components/Toast/toast-store'
import { OverlayProvider } from '../../OverlayProvider'
import { createMockElectronAPI } from '../../platform/electron-api-mock'
import { DEFAULT_SETTINGS } from '../../platform/settings'
import { findDialog, findTitlebarButton, getDialog, queryDialog } from '../../test-queries'

afterEach(() => {
  dismissAllToasts()
  vi.unstubAllGlobals()
})

async function setup(options: FixtureOptions = {}) {
  const client = createFixtureClient(options)
  const setZoom = vi.fn(async () => {})
  const bridge = createMockElectronAPI({ setZoom })
  await bridge.writeSettings({
    ...DEFAULT_SETTINGS, scale: 150, transcribeLang: 'de', transcribeModel: 'small', transcribeModelHistory: ['small'], recentTranscriptIds: [3, 1],
  })
  vi.stubGlobal('electronAPI', bridge)
  render(<ApiProvider client={client}><OverlayProvider><App /></OverlayProvider></ApiProvider>)
  await screen.findByRole('region', { name: 'This week' })
  return { client, bridge, setZoom }
}

const settings = () => getDialog('Settings')
async function openData() {
  await userEvent.click(await findTitlebarButton('Settings'))
  await userEvent.click(within(await findDialog('Settings')).getByRole('tab', { name: 'Data' }))
}
const confirmDialog = () => screen.queryByRole('alertdialog')

test('Reset asks over Settings, then puts every preference back but the recent recordings', async () => {
  const { bridge, client, setZoom } = await setup()
  await client.setHandleFormat('f.last')
  await client.setMcpEnabled(true)
  await client.setUseGpu(false)
  await openData()
  await userEvent.click(within(settings()).getByRole('button', { name: 'Reset' }))
  const confirm = await screen.findByRole('alertdialog', { name: 'Reset preferences?' })
  expect(confirm.textContent).toContain('Transcripts, downloaded models and recordings are kept.')
  expect(confirm.textContent).not.toMatch(/token/i)
  await userEvent.click(within(confirm).getByRole('button', { name: 'Reset' }))
  await waitFor(() => expect(confirmDialog()).toBeNull())
  expect(await screen.findByText('Preferences reset to defaults.')).toBeTruthy()
  expect(await bridge.readSettings()).toEqual({ ...DEFAULT_SETTINGS, recentTranscriptIds: [3, 1] })
  expect(setZoom).toHaveBeenLastCalledWith(1)
  expect(await client.getHandleFormat()).toBe('first.last')
  expect(await client.getMcpEnabled()).toBe(false)
  expect((await client.getGpuStatus()).use_gpu).toBe(true)
  expect(settings()).toBeTruthy()
})

test('Cancel resets nothing', async () => {
  const { bridge } = await setup()
  await openData()
  await userEvent.click(within(settings()).getByRole('button', { name: 'Reset' }))
  await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel' }))
  await waitFor(() => expect(confirmDialog()).toBeNull())
  expect((await bridge.readSettings()).scale).toBe(150)
})

test('Delete all data asks first, deletes, says what went, and the library is empty', async () => {
  const { client } = await setup()
  await client.setMcpEnabled(true)
  await client.setUseGpu(false)
  await openData()
  await userEvent.click(within(settings()).getByRole('button', { name: 'Delete' }))
  const confirm = await screen.findByRole('alertdialog', { name: 'Delete all data?' })
  expect(confirm.textContent).toContain('This cannot be undone.')
  expect(confirm.textContent).toContain('the MCP server is turned off')
  await waitFor(() => expect(document.activeElement).toBe(within(confirm).getByRole('button', { name: 'Cancel' })))
  await userEvent.click(within(confirm).getByRole('button', { name: 'Delete everything' }))
  expect(await screen.findByText(/^Deleted \d+ transcripts?, \d+ speakers? and \d+ files?\.$/)).toBeTruthy()
  expect(await client.getMcpEnabled()).toBe(false)
  expect((await client.getGpuStatus()).use_gpu).toBe(true)
  await userEvent.click(within(settings()).getByRole('button', { name: 'Close' }))
  await waitFor(() => expect(queryDialog('Settings')).toBeNull())
  expect(await within(screen.getByRole('main', { name: 'Transcript' })).findByText(/To make a new transcription, press/)).toBeTruthy()
})

test('after Delete all data the calendars are read again, as they stay without their events', async () => {
  const { bridge } = await setup()
  const refreshCalendars = vi.fn(async () => {})
  bridge.refreshCalendars = refreshCalendars
  await openData()
  await userEvent.click(within(settings()).getByRole('button', { name: 'Delete' }))
  const confirm = await screen.findByRole('alertdialog', { name: 'Delete all data?' })
  await userEvent.click(within(confirm).getByRole('button', { name: 'Delete everything' }))
  await waitFor(() => expect(refreshCalendars).toHaveBeenCalledWith())
})

test('Delete all data is off while a transcription runs, and says why', async () => {
  const { client } = await setup()
  await act(async () => {
    client.playEvents({ steps: [{ afterMs: 0, event: queueSnapshot({ jobs: [{ ...QUEUE_JOB, id: 'a', status: 'running' }], running_job_id: 'a' }) }] })
    await new Promise(resolve => setTimeout(resolve, 20))
  })
  await openData()
  expect(within(settings()).getByRole('button', { name: 'Delete' })).toHaveProperty('disabled', true)
  expect(within(settings()).getByLabelText('Delete all data: Pause the transcription queue first.')).toBeTruthy()
})

test('a refusal of the backend is said in a toast', async () => {
  await setup({ overrides: { resetData: () => Promise.reject(new ApiError(409, 'A recording is in progress')) } })
  await openData()
  await userEvent.click(within(settings()).getByRole('button', { name: 'Delete' }))
  await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete everything' }))
  expect(await screen.findByText('Could not delete data: A recording is in progress')).toBeTruthy()
  expect(screen.getByRole('region', { name: 'This week', hidden: true })).toBeTruthy()
})
