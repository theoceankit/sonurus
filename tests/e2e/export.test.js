'use strict'

// Export in the header opens its sheet. Options are kept in settings.json, and a file
// is saved as they say: here the note alone, then the transcript with the note.
// The save dialog of the main process is replaced: it takes the request and says saved.
// Audio goes the whole way: the backend encodes the seeded wav with ffmpeg and the main
// process writes the mp3 where the dialog, replaced, says.

const test   = require('node:test')
const assert = require('node:assert')
const fs     = require('fs')
const os     = require('os')
const path   = require('path')
const { startApp, savedSettings, assertEventually } = require('./harness')

async function stubSaveExport(app) {
  await app.evaluate(({ ipcMain }) => {
    globalThis.exportRequests = []
    ipcMain.removeHandler('save-export')
    ipcMain.handle('save-export', (_event, request) => {
      globalThis.exportRequests.push(request)
      return { status: 'saved' }
    })
  })
}
const requests = app => app.evaluate(() => globalThis.exportRequests)

test('Export saves the file picked in its sheet, with what Options say', async t => {
  const app = await startApp()
  t.after(app.stop)
  const { page } = app
  await stubSaveExport(app.app)
  const main = page.getByRole('main', { name: 'Transcript' })
  await main.getByRole('heading', { name: 'Weekly sync' }).waitFor()

  // The notes tab gets a line, so the recording has a note.
  await page.getByRole('tab', { name: 'Notes' }).click()
  const note = page.getByRole('textbox', { name: 'Notes' })
  await note.click()
  await page.keyboard.type('Release on Friday')

  await main.getByRole('button', { name: 'Export' }).click()
  const sheet = page.getByRole('dialog', { name: 'Export' })
  await sheet.getByRole('button', { name: 'Options' }).click()
  const options = page.getByRole('dialog', { name: 'Export options' })
  await options.getByRole('switch', { name: 'Notes' }).click()
  await options.getByRole('switch', { name: 'Transcript' }).click()
  await assertEventually(() => {
    const saved = savedSettings(app.dataDir)
    return saved.exportNotes === true && saved.exportTranscript === false
  }, 'Options are saved')
  // Back, as Escape is the unit test's: here a key press now and then went unheard.
  await options.getByRole('button', { name: 'Back' }).click()
  await page.getByRole('dialog', { name: 'Export' }).getByRole('button', { name: 'Markdown' }).click()
  await page.getByText('Exported').first().waitFor()
  let sent = await requests(app.app)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].format, 'md')
  assert.equal(sent[0].text, '# Weekly sync\n\nRelease on Friday\n')

  // The transcript back in: the note closes it under its own heading.
  await main.getByRole('button', { name: 'Export' }).click()
  await page.getByRole('dialog', { name: 'Export' }).getByRole('button', { name: 'Options' }).click()
  await page.getByRole('dialog', { name: 'Export options' }).getByRole('switch', { name: 'Transcript' }).click()
  // Back, not Escape: the toast of the last export is still up, and Escape closes it first.
  await page.getByRole('dialog', { name: 'Export options' }).getByRole('button', { name: 'Back' }).click()
  await page.getByRole('dialog', { name: 'Export' }).getByRole('button', { name: 'Plain text' }).click()
  await assertEventually(async () => (await requests(app.app)).length === 2, 'the second export is sent')
  sent = await requests(app.app)
  assert.equal(sent[1].format, 'txt')
  assert.match(sent[1].text, /^Weekly sync\n\nAnna Petrova 00:00\nGood morning, everyone\./)
  assert.match(sent[1].text, /\n\nNotes\n\nRelease on Friday\n$/)
})

test('Audio saves the recording as an mp3 the backend encodes', async t => {
  const app = await startApp()
  t.after(app.stop)
  const { page } = app
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'sonorus-e2e-audio-'))
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }))
  await app.app.evaluate(({ dialog }, target) => {
    globalThis.audioDialogs = []
    dialog.showSaveDialog = async (_window, options) => {
      globalThis.audioDialogs.push(options)
      return { canceled: false, filePath: target }
    }
  }, path.join(folder, 'weekly'))
  const main = page.getByRole('main', { name: 'Transcript' })
  await main.getByRole('heading', { name: 'Weekly sync' }).waitFor()

  await main.getByRole('button', { name: 'Export' }).click()
  await page.getByRole('dialog', { name: 'Export' }).getByRole('button', { name: 'Audio' }).click()
  await page.getByText('Exported').first().waitFor({ timeout: 30_000 })

  const [options] = await app.app.evaluate(() => globalThis.audioDialogs)
  assert.equal(path.basename(options.defaultPath), 'Weekly sync.mp3')
  assert.deepEqual(options.filters.map(filter => filter.extensions), [['mp3']])
  // The name picked had no extension, and got it.
  assert.deepEqual(fs.readdirSync(folder), ['weekly.mp3'])
  const data = fs.readFileSync(path.join(folder, 'weekly.mp3'))
  assert.ok(data.length > 1000, `${data.length} bytes`)
  assert.ok(data.subarray(0, 3).toString() === 'ID3' || data[0] === 0xff, 'an mp3')
  // Nothing new in the recordings folder: the backend encoded into its temp folder.
  assert.deepEqual(fs.readdirSync(path.join(app.dataDir, 'recordings')).filter(name => name.endsWith('.mp3')), [])
})
