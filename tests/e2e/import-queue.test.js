'use strict'

// A file goes into the queue, which waits on manual start: its settings change,
// then it is deleted again, and the original file stays where it was.

const test   = require('node:test')
const assert = require('node:assert/strict')
const fs     = require('fs')
const path   = require('path')
const { startApp, stubOpenFiles, api } = require('./harness')

test('an imported file waits in the queue, can be edited and deleted', async t => {
  const app = await startApp()
  t.after(app.stop)
  const { page } = app

  const file = path.join(app.dataDir, 'import', 'Team call.wav')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.copyFileSync(path.join(app.dataDir, 'recordings', 'design-review.wav'), file)
  await stubOpenFiles(app.app, [file])

  await page.getByRole('button', { name: 'New recording' }).click()
  await page.getByRole('dialog', { name: 'New recording' }).getByRole('button', { name: 'Import files' }).click()
  const dialog = page.getByRole('dialog', { name: 'Import files' })
  await dialog.getByRole('button', { name: 'Choose files' }).click()
  await dialog.getByRole('list', { name: 'Files to import' }).getByText('Team call.wav').waitFor()
  await dialog.getByRole('button', { name: 'Import', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })

  // At the top of This week; the queue waits for a manual start, so its job has the Paused dot.
  const queue = page.getByRole('region', { name: 'This week' })
  await queue.getByRole('img', { name: 'Paused' }).waitFor()
  await queue.getByRole('button', { name: 'Paused Team call' }).waitFor()
  const [job] = (await api('GET', '/queue')).jobs
  assert.equal(job.whisper_model, 'small')
  assert.notEqual(job.audio_path, file, 'the queue works on its own copy')

  await queue.getByRole('button', { name: 'More' }).click()
  await page.getByRole('menuitem', { name: 'Transcription settings' }).click()
  const settings = page.getByRole('dialog', { name: 'Transcription settings' })
  await settings.getByRole('textbox', { name: 'Title' }).fill('Team call, Monday')
  await settings.getByRole('button', { name: 'Save' }).click()
  await queue.getByRole('button', { name: 'Paused Team call, Monday' }).waitFor()

  await queue.getByRole('button', { name: 'More' }).click()
  await page.getByRole('menuitem', { name: 'Remove from queue' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click()
  await queue.getByRole('button', { name: /Team call/ }).waitFor({ state: 'detached' })
  assert.deepEqual((await api('GET', '/queue')).jobs, [])
  assert.ok(fs.existsSync(file), 'the original file is kept')
})

test('a file that is not audio fails in the queue with what to do, before any model loads', async t => {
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

  const queue = page.getByRole('region', { name: 'This week' })
  await queue.getByRole('button', { name: 'Paused Broken call' }).waitFor()
  await queue.getByRole('button', { name: 'More' }).click()
  await page.getByRole('menuitem', { name: 'Resume queue' }).click()

  // The models seeded here are empty: a job that got as far as loading them would fail otherwise.
  await page.getByText('Could not read the file of "Broken call"').first().waitFor()
  const [job] = (await api('GET', '/queue')).jobs
  assert.equal(job.status, 'failed')
  assert.equal(job.error_code, 'audio_unreadable')

  await queue.getByRole('button', { name: /Broken call$/ }).click()
  const centre = page.getByRole('main', { name: 'Transcript' })
  await centre.getByText('The file could not be read').waitFor()
  await centre.getByText('It may be damaged or not an audio file. Remove it from the queue and import the file again.').waitFor()
})
