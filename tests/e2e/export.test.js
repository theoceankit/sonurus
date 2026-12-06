'use strict'

// Export in the header opens its sheet. Options are kept in settings.json, and a file
// is saved as they say: here the note alone, then the transcript with the note.
// The save dialog of the main process is replaced: it takes the request and says saved.

const test   = require('node:test')
const assert = require('node:assert')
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
  await page.keyboard.press('Escape')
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
