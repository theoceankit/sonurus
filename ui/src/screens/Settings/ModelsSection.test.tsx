import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { ApiProvider } from '../../api/ApiProvider'
import { ApiError } from '../../api/client'
import { QUEUE_JOB, queueSnapshot } from '../../api/fixtures/data'
import { createFixtureClient, FIXTURE_MODELS_DIR, type FixtureClient, type FixtureOptions } from '../../api/fixtures/fixture-client'
import type { QueueJob, QueueSnapshot } from '../../api/types'
import { App } from '../../App'
import { dismissAllToasts } from '../../components/Toast/toast-store'
import { OverlayProvider } from '../../OverlayProvider'
import type { ElectronSettings } from '../../platform/electron-api'
import { createMockElectronAPI } from '../../platform/electron-api-mock'
import { DEFAULT_SETTINGS } from '../../platform/settings'
import { folderName } from './ModelsSection'
import { findDialog, findTitlebarButton, getDialog, queryDialog, toasts } from '../../test-queries'

afterEach(() => {
  dismissAllToasts()
  vi.unstubAllGlobals()
})

async function setup(options: FixtureOptions = {}, saved: Partial<ElectronSettings> = {}) {
  const client = createFixtureClient({ downloadStepMs: 5, ...options })
  const bridge = createMockElectronAPI()
  await bridge.writeSettings({ ...DEFAULT_SETTINGS, ...saved })
  vi.stubGlobal('electronAPI', bridge)
  render(<ApiProvider client={client}><OverlayProvider><App /></OverlayProvider></ApiProvider>)
  return { client, bridge }
}

// A download in the fixture goes up in four steps, then GET /models is read again,
// and each step renders the whole list again: about 300 ms here, past the default second
// of waitFor on a slow CI runner. The tests that wait for a download to end allow longer.
const DOWNLOAD_ENDS = { timeout: 3000 }

const settings = () => getDialog('Settings')
async function openSection(name: string) {
  await userEvent.click(await findTitlebarButton('Settings'))
  await userEvent.click(within(await findDialog('Settings')).getByRole('tab', { name }))
}
// A row and a card by their label, and the folder link by its text: a role query
// over the whole dialog costs about 30 ms in jsdom, several times that on CI, and
// the download tests poll these on every change of the progress
// (development.md, Tests of a whole screen). Buttons are queried by role inside a row.
const row = (name: string) => within(settings()).getByLabelText(name, { selector: '[role="group"]' })
const inRow = (name: string, button: string) => within(row(name)).queryByRole('button', { name: button })

test('Models lists Whisper and diarization with what is installed and the one in use', async () => {
  await setup({ installedModels: ['small', 'large-v3', 'diarize'] }, { transcribeModel: 'small', transcribeModelHistory: ['small'] })
  await openSection('Models')
  await within(settings()).findByRole('group', { name: 'Whisper Small' })
  expect(row('Whisper Small').textContent).toContain('Default')
  expect(inRow('Whisper Small', 'Use')).toBeNull()
  expect(row('Whisper Large v3').textContent).not.toMatch(/Recommended|Best|Installed/)
  expect(inRow('Whisper Large v3', 'Use')).toBeTruthy()
  expect(inRow('Whisper Tiny', 'Download')).toBeTruthy()
  // Comes with the app: Built in, and no button at all.
  expect(row('Pyannote Community 1').textContent).toContain('Built in')
  expect(row('Pyannote Community 1').querySelectorAll('button')).toHaveLength(0)
  expect(row('Pyannote Community 1').textContent).not.toContain('Speaker separation')
  expect(within(settings()).queryByRole('status')).toBeNull()
})

test('Use makes a model the default, saved with its history and without a toast', async () => {
  const { bridge } = await setup({ installedModels: ['small', 'large-v3', 'diarize'] }, { transcribeModel: 'small', transcribeModelHistory: ['small'] })
  await openSection('Models')
  await userEvent.click((await within(settings()).findByRole('group', { name: 'Whisper Large v3' })).querySelector('button')!)
  await waitFor(() => expect(row('Whisper Large v3').textContent).toContain('Default'))
  expect(await bridge.readSettings()).toMatchObject({ transcribeModel: 'large-v3', transcribeModelHistory: ['small', 'large-v3'] })
  expect(screen.queryByText(/is now the default transcription model/)).toBeNull()
})

test.each([
  [[], false, 'No model selected — download a Whisper model to transcribe'],
  [['small'], true, 'Diarization model is missing — reinstall Sonorus to identify speakers'],
])('without the models a job needs, a hint over the list (%o, broken installation: %o)', async (installedModels, brokenInstall, hint) => {
  await setup({ installedModels, brokenInstall })
  await openSection('Models')
  expect((await within(settings()).findByRole('status')).textContent!.trim()).toBe(hint)
})

test('a download shows its progress, goes on after Settings close, and its model is then installed', async () => {
  await setup({ installedModels: ['small', 'diarize'], downloadStepMs: 60 }, { transcribeModel: 'small' })
  await openSection('Models')
  await userEvent.click(inRow('Whisper Tiny', 'Download') ?? (await within(settings()).findByRole('group', { name: 'Whisper Tiny' })).querySelector('button')!)
  expect(await within(row('Whisper Tiny')).findByRole('progressbar')).toBeTruthy()
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(queryDialog('Settings')).toBeNull())
  await openSection('Models')
  await waitFor(() => expect(inRow('Whisper Tiny', 'Delete Whisper Tiny')).toBeTruthy())
  expect(inRow('Whisper Tiny', 'Use')).toBeTruthy()
})

test('Cancel stops a download', async () => {
  const { client } = await setup({ installedModels: ['small', 'diarize'], downloadStepMs: 1000 })
  const cancel = vi.spyOn(client, 'cancelModelDownload')
  await openSection('Models')
  await userEvent.click((await within(settings()).findByRole('group', { name: 'Whisper Tiny' })).querySelector('button')!)
  await userEvent.click(await waitFor(() => inRow('Whisper Tiny', 'Cancel')!))
  await waitFor(() => expect(cancel).toHaveBeenCalled())
  await waitFor(() => expect(inRow('Whisper Tiny', 'Download')).toBeTruthy())
})

test('a failed download says why in its row in words of its own, with no toast, and Retry starts it again', async () => {
  const { client } = await setup({ installedModels: ['small', 'diarize'], downloadFails: 'network' })
  await openSection('Models')
  await userEvent.click((await within(settings()).findByRole('group', { name: 'Whisper Tiny' })).querySelector('button')!)
  const alert = await within(row('Whisper Tiny')).findByRole('alert')
  expect(alert.textContent).toBe('Download failed. No connection to HuggingFace. Check the internet connection and try again.')
  expect(screen.queryByText(/timed out/)).toBeNull()
  const start = vi.spyOn(client, 'startModelDownload')
  await userEvent.click(inRow('Whisper Tiny', 'Retry')!)
  expect(start).toHaveBeenCalledWith('tiny')
})


test('Alignment lists the models of the languages, English among them', async () => {
  await setup({ installedModels: ['small', 'diarize', 'ru'] })
  await openSection('Languages')
  await within(settings()).findByRole('group', { name: 'Russian' })
  expect(inRow('Russian', 'Delete Russian')).toBeTruthy()
  expect(row('Russian').textContent).not.toMatch(/Русский|wav2vec2|Installed/)
  expect(inRow('Czech', 'Download')).toBeTruthy()
  expect(inRow('English', 'Download')).toBeTruthy()
  expect(row('English').textContent).toContain('~378 MB')
  expect(settings().textContent).toContain('Download a model for each language you transcribe.')
  expect(settings().textContent).not.toContain('Not needed')
})

test('Alignment downloads a model', async () => {
  await setup({ installedModels: ['small', 'diarize'] })
  await openSection('Languages')
  await userEvent.click((await within(settings()).findByRole('group', { name: 'Czech' })).querySelector('button')!)
  await waitFor(() => expect(inRow('Czech', 'Delete Czech')).toBeTruthy(), DOWNLOAD_ENDS)
})

test('the empty screen opens Settings on Models', async () => {
  await setup({ scenario: 'empty' })
  const centre = await screen.findByRole('main', { name: 'Transcript' })
  await userEvent.click(await within(centre).findByRole('button', { name: 'Settings' }))
  expect(within(await findDialog('Settings')).getByRole('tab', { name: 'Models', selected: true })).toBeTruthy()
})

const job = (id: string, change: Partial<QueueJob>): QueueJob => ({ ...QUEUE_JOB, id, title: `Call ${id}`, ...change })
const queueOf = (client: FixtureClient, snapshot: Partial<QueueSnapshot>) => act(async () => {
  client.playEvents({ steps: [{ afterMs: 0, event: queueSnapshot(snapshot) }] })
  await new Promise(resolve => setTimeout(resolve, 20))
})
const alert = () => screen.queryByRole('alertdialog')

test('delete: a model no queued job needs goes at once, and the default moves on', async () => {
  const { client, bridge } = await setup({ installedModels: ['small', 'large-v3', 'diarize'] }, { transcribeModel: 'small', transcribeModelHistory: ['small'] })
  const remove = vi.spyOn(client, 'deleteModel')
  await openSection('Models')
  await userEvent.click(await within(settings()).findByRole('button', { name: 'Delete Whisper Small' }))
  expect(alert()).toBeNull()
  expect(remove).toHaveBeenCalledWith('small')
  await waitFor(() => expect(inRow('Whisper Small', 'Download')).toBeTruthy())
  expect(await toasts().findByText('Whisper Large v3 is now the default transcription model')).toBeTruthy()
  await waitFor(async () => expect((await bridge.readSettings()).transcribeModel).toBe('large-v3'))
})

test('delete: a model queued jobs need asks first over Settings; Cancel keeps it, Delete deletes it', async () => {
  const { client } = await setup({ installedModels: ['small', 'large-v3', 'diarize'] })
  await queueOf(client, { jobs: [job('a', { whisper_model: 'small' }), job('b', { whisper_model: 'small', status: 'failed' })] })
  const remove = vi.spyOn(client, 'deleteModel')
  await openSection('Models')
  const button = await within(settings()).findByRole('button', { name: 'Delete Whisper Small' })
  await userEvent.click(button)
  const confirm = await screen.findByRole('alertdialog', { name: 'Delete Whisper Small?' })
  expect(confirm.textContent).toContain('2 jobs in the queue use Whisper Small. Delete anyway?')
  await waitFor(() => expect(document.activeElement).toBe(within(confirm).getByRole('button', { name: 'Cancel' })))
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(alert()).toBeNull())
  expect(remove).not.toHaveBeenCalled()
  expect(settings()).toBeTruthy()
  await waitFor(() => expect(document.activeElement).toBe(button))
  await userEvent.click(button)
  await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' }))
  await waitFor(() => expect(alert()).toBeNull())
  expect(remove).toHaveBeenCalledWith('small')
  await waitFor(() => expect(inRow('Whisper Small', 'Download')).toBeTruthy())
  expect(getDialog('Settings')).toBeTruthy()
  // Its row has no delete button now: the focus is in Settings.
  await waitFor(() => expect(settings().contains(document.activeElement)).toBe(true))
})

test('the diarization model in a broken installation is still built in, with nothing to download', async () => {
  await setup({ installedModels: ['small'], brokenInstall: true })
  await openSection('Models')
  await within(settings()).findByRole('group', { name: 'Pyannote Community 1' })
  expect(row('Pyannote Community 1').textContent).toContain('Built in')
  expect(row('Pyannote Community 1').querySelectorAll('button')).toHaveLength(0)
})

test('delete: the model of the running transcription cannot be deleted, and says why', async () => {
  const { client } = await setup({ installedModels: ['small', 'large-v3', 'diarize'] })
  await queueOf(client, { jobs: [job('a', { whisper_model: 'small', status: 'running' })], running_job_id: 'a' })
  await openSection('Models')
  await waitFor(() => expect(within(settings()).getByRole('button', { name: 'Delete Whisper Small' })).toHaveProperty('disabled', true))
  expect(within(settings()).getByLabelText('Whisper Small cannot be deleted: In use by the running transcription')).toBeTruthy()
  expect(within(settings()).getByRole('button', { name: 'Delete Whisper Large v3' })).toHaveProperty('disabled', false)
})

test('delete: a refusal of the backend is said in a toast, and the model stays', async () => {
  await setup({ installedModels: ['small', 'diarize'], overrides: { deleteModel: () => Promise.reject(new ApiError(409, 'In use by the running transcription')) } })
  await openSection('Models')
  await userEvent.click(await within(settings()).findByRole('button', { name: 'Delete Whisper Small' }))
  expect(await screen.findByText('In use by the running transcription')).toBeTruthy()
  expect(inRow('Whisper Small', 'Delete Whisper Small')).toBeTruthy()
})

test('Languages shows each alignment model with the size GET /models gives', async () => {
  await setup({ installedModels: ['small', 'diarize'] })
  await openSection('Languages')
  await within(settings()).findByRole('group', { name: 'Vietnamese' })
  expect(row('Vietnamese').textContent).toContain('~385 MB')
  expect(row('Norwegian').textContent).toContain('~3.9 GB')
  expect(row('Czech').textContent).toContain('~1.3 GB')
})

test('delete: the alignment model of the default language sets it to Detect, with a toast', async () => {
  const { bridge } = await setup({ installedModels: ['small', 'diarize', 'ru', 'uk'] }, { transcribeLang: 'ru' })
  await openSection('Languages')
  await userEvent.click(await within(settings()).findByRole('button', { name: 'Delete Russian' }))
  expect(await toasts().findByText('Default language changed to Detect automatically')).toBeTruthy()
  await waitFor(async () => expect((await bridge.readSettings()).transcribeLang).toBe('auto'))
  await userEvent.click(within(settings()).getByRole('button', { name: 'Delete Ukrainian' }))
  await waitFor(() => expect(inRow('Ukrainian', 'Download')).toBeTruthy())
  expect((await bridge.readSettings()).transcribeLang).toBe('auto')
})

test('delete: an alignment model queued jobs in its language need asks first', async () => {
  const { client } = await setup({ installedModels: ['small', 'diarize', 'ru'] })
  await queueOf(client, { jobs: [job('a', { language: 'ru' }), job('b', { language: null })] })
  await openSection('Languages')
  await userEvent.click(await within(settings()).findByRole('button', { name: 'Delete Russian' }))
  expect((await screen.findByRole('alertdialog')).textContent).toContain('1 job in the queue uses Russian.')
})

test('the diarization card says the model comes with the app, with no token to set', async () => {
  await setup({ installedModels: ['small'] })
  await openSection('Models')
  const card = await within(settings()).findByRole('region', { name: 'Speaker diarization' })
  expect(card.textContent).toContain('It comes with Sonorus: nothing to download.')
  expect(card.textContent).not.toMatch(/token|API Keys/i)
})

// The cards whose description ends in the line of the models folder.
const card = (name: string) => within(settings()).getByLabelText(name, { selector: 'section' })
const folderLink = (name = 'Transcription') => within(card(name)).queryByText('.models', { selector: 'button' })

test('the Transcription card names the models folder, and the name opens it', async () => {
  const { bridge } = await setup({ installedModels: ['small', 'diarize'] })
  const show = vi.fn(async () => '')
  bridge.showModelsFolder = show
  await openSection('Models')
  await waitFor(() => expect(folderLink()).toBeTruthy())
  expect(card('Transcription').textContent).toContain('Every downloaded model is kept in the .models folder.')
  expect(card('Transcription').textContent).not.toContain(FIXTURE_MODELS_DIR)
  await userEvent.click(folderLink()!)
  expect(show).toHaveBeenCalledWith()
  expect(screen.queryByRole('alert')).toBeNull()
})

test('the whole path of the models folder is in the tooltip of its name', async () => {
  await setup({ installedModels: ['small', 'diarize'] })
  await openSection('Models')
  await waitFor(() => expect(folderLink()).toBeTruthy())
  await userEvent.hover(folderLink()!)
  expect((await screen.findByRole('tooltip')).textContent).toBe(FIXTURE_MODELS_DIR)
  expect(folderLink()!.hasAttribute('title')).toBe(false)
})

test('before the first download the folder does not exist: the name is text, with the path in its tooltip', async () => {
  await setup({ noModels: true })
  await openSection('Models')
  await waitFor(() => expect(card('Transcription').textContent).toContain('Downloaded models will be kept in the .models folder.'))
  expect(folderLink()).toBeNull()
  await userEvent.hover(within(card('Transcription')).getByText('.models'))
  expect((await screen.findByRole('tooltip')).textContent).toBe(FIXTURE_MODELS_DIR)
})

test('the folder appears with the first download, and its name becomes a link', async () => {
  await setup({ noModels: true })
  await openSection('Models')
  await waitFor(() => expect(card('Transcription').textContent).toContain('will be kept'))
  await userEvent.click(inRow('Whisper Tiny', 'Download')!)
  await waitFor(() => expect(folderLink()).toBeTruthy(), DOWNLOAD_ENDS)
})

test('a folder that does not open is said in a toast with the reason', async () => {
  const { bridge } = await setup({ installedModels: ['small', 'diarize'] })
  bridge.showModelsFolder = async () => 'Failed to open path'
  await openSection('Models')
  await waitFor(() => expect(folderLink()).toBeTruthy())
  await userEvent.click(folderLink()!)
  expect(await toasts().findByText('Could not open the models folder: Failed to open path')).toBeTruthy()
})

test('Languages names the models folder the same way, and the name opens it', async () => {
  const { bridge } = await setup({ installedModels: ['small', 'diarize', 'ru'] })
  const show = vi.fn(async () => '')
  bridge.showModelsFolder = show
  await openSection('Languages')
  await waitFor(() => expect(folderLink('Word timings')).toBeTruthy())
  expect(card('Word timings').textContent).toContain('Every downloaded model is kept in the .models folder.')
  await userEvent.click(folderLink('Word timings')!)
  expect(show).toHaveBeenCalledWith()
})

test.each([
  ['/home/me/.config/sonorus/.models', '.models'],
  ['/home/me/.config/sonorus/.models/', '.models'],
  ['C:\\Users\\me\\AppData\\Roaming\\sonorus\\.models', '.models'],
])('the folder of %s is named %s', (path, name) => {
  expect(folderName(path)).toBe(name)
})

test('live transcription is off at first; turned on it is saved with its model, base by default', async () => {
  const { bridge } = await setup({ installedModels: ['small', 'base', 'diarize'] })
  await openSection('Models')
  const toggle = await within(settings()).findByRole('switch', { name: 'Text while recording' })
  expect(toggle.getAttribute('aria-checked')).toBe('false')
  expect(within(row('Live model')).getByRole('combobox', { name: 'Live model' }).hasAttribute('disabled')).toBe(true)
  await userEvent.click(toggle)
  await waitFor(async () => expect((await bridge.readSettings()).liveTranscription).toBe(true))
  expect((await bridge.readSettings()).liveTranscriptionModel).toBe('base')
  expect(within(row('Live model')).getByRole('combobox', { name: 'Live model' }).textContent).toContain('Whisper Base')
  expect(within(settings()).queryByRole('status')).toBeNull()
})

test('a live model not downloaded says so, and downloads from there', async () => {
  await setup({ installedModels: ['small', 'diarize'] }, { liveTranscription: true })
  await openSection('Models')
  const note = await within(row('Live model')).findByRole('status')
  expect(note.textContent).toContain('Whisper Base is not downloaded')
  await userEvent.click(within(note).getByRole('button', { name: 'Download (74 MB)' }))
  await waitFor(() => expect(within(row('Live model')).queryByRole('status')).toBeNull(), DOWNLOAD_ENDS)
})
