'use strict'

// With the sidebar closed the queue is a plate in the title bar: it resumes the
// queue, says when only failed jobs are left, and opens the sidebar.

const test   = require('node:test')
const assert = require('node:assert/strict')
const fs     = require('fs')
const path   = require('path')
const { startApp, stubOpenFiles } = require('./harness')

test('the queue in the title bar while the sidebar is closed', async t => {
  const app = await startApp()
  t.after(app.stop)
  const { page } = app

  const file = path.join(app.dataDir, 'import', 'Broken call.wav')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, 'this is not audio\n'.repeat(50))
  await stubOpenFiles(app.app, [file])

  await page.getByRole('button', { name: 'New recording' }).click()
  await page.getByRole('dialog', { name: 'New recording' }).getByRole('button', { name: 'Import files' }).click()
  const dialog = page.getByRole('dialog', { name: 'Import files' })
  await dialog.getByRole('button', { name: 'Choose files' }).click()
  await dialog.getByRole('list', { name: 'Files to import' }).getByText('Broken call.wav').waitFor()
  await dialog.getByRole('button', { name: 'Import', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  await page.getByRole('region', { name: 'Transcription queue' }).getByText('Paused').waitFor()

  const plate = page.getByRole('group', { name: 'Queue status' })
  assert.equal(await plate.count(), 0, 'no plate while the sidebar shows the queue')
  await page.getByRole('button', { name: 'Toggle sidebar' }).click()
  await plate.getByRole('button', { name: 'Show queue: Transcription paused, 1 waiting' }).waitFor()
  assert.equal(await plate.getByRole('button', { name: /^Show queue/ }).textContent(), 'Transcription paused1')

  // Started by hand from the plate, the job fails on the file: nothing is left to run.
  await plate.getByRole('button', { name: 'Resume queue' }).click()
  await plate.getByRole('button', { name: 'Show queue: 1 failed' }).waitFor({ timeout: 30000 })
  assert.equal(await plate.getByRole('button', { name: /^Show queue/ }).textContent(), '1 transcription failed')
  assert.equal(await plate.getByRole('button', { name: /queue$/ }).count(), 0, 'no Pause or Resume')

  await plate.getByRole('button', { name: /^Show queue/ }).click()
  await page.getByRole('region', { name: 'Transcription queue' }).getByRole('button', { name: 'Failed Broken call' }).waitFor()
  await plate.waitFor({ state: 'detached' })
})
