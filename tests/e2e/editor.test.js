'use strict'

// The newest recording opens at start. It plays, a turn changes speaker and
// back with Undo, and its title and text are edited.
//
// The toast of a new speaker renders a moment before the transcript that
// changed with it, and edited titles and text show before the backend has
// them: what follows them is awaited, never read at once.

const test   = require('node:test')
const assert = require('node:assert')
const { startApp, assertEventually, api } = require('./harness')

test('the editor plays, changes a speaker with Undo, and edits the title and the text', async t => {
  const app = await startApp()
  t.after(app.stop)
  const { page } = app
  const main = page.getByRole('main', { name: 'Transcript' })
  const text = main.getByRole('group', { name: 'Transcript text' })
  const player = page.getByRole('region', { name: 'Player' })
  await main.getByRole('heading', { name: 'Weekly sync' }).waitFor()

  // Playing moves the clock; pausing stops it.
  await player.getByRole('button', { name: 'Play', exact: true }).click()
  await player.getByRole('button', { name: 'Pause', exact: true }).waitFor()
  await player.getByText(/^00:0[1-9]$/).first().waitFor()
  await player.getByRole('button', { name: 'Pause', exact: true }).click()

  // A turn of Mark Ellis goes to Anna Petrova, then back.
  await text.getByRole('button', { name: 'Mark Ellis' }).first().click()
  await page.getByRole('dialog', { name: 'Change speaker' }).getByRole('option', { name: /Anna Petrova/ }).click()
  // Radix also puts the toast's text in a live region outside the toasts for a second.
  const toasts = page.getByRole('region', { name: /Notifications/ })
  await toasts.getByText('Assigned to Anna Petrova').waitFor()
  await assertEventually(async () => await text.getByRole('button', { name: 'Mark Ellis' }).count() === 1,
    'one turn of Mark Ellis is left')
  await toasts.getByRole('button', { name: 'Undo' }).click()
  await text.getByRole('button', { name: 'Mark Ellis' }).nth(1).waitFor()

  // The title, in the editor and in the list.
  await main.getByRole('heading', { level: 1 }).getByRole('button').click()
  await main.getByRole('textbox').fill('Weekly sync, week 45')
  await page.keyboard.press('Enter')
  await main.getByRole('heading', { name: 'Weekly sync, week 45' }).waitFor()
  await page.getByRole('complementary', { name: 'Recordings' }).getByText('Weekly sync, week 45').waitFor()

  // The text of one paragraph.
  await text.getByText('The installers are ready for testing.').hover()
  await text.getByRole('toolbar', { name: 'Paragraph' }).getByRole('button', { name: 'Edit' }).click()
  const field = text.getByRole('textbox')
  await field.fill('The installers are ready for review.')
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter')
  await text.getByText('The installers are ready for review.').waitFor()

  await assertEventually(async () => {
    const saved = (await api('GET', '/transcripts')).find(item => item.title === 'Weekly sync, week 45')
    if (!saved) return false
    const { segments } = await api('GET', `/transcripts/${saved.id}`)
    return segments.some(segment => segment.text === 'The installers are ready for review.')
  }, 'the backend has the new title and text')
})

test('the menu of a recording in the list renames it and marks it unread and read', async t => {
  const app = await startApp()
  t.after(app.stop)
  const { page } = app
  const main = page.getByRole('main', { name: 'Transcript' })
  const list = page.getByRole('complementary', { name: 'Recordings' })
  await main.getByRole('heading', { name: 'Weekly sync' }).waitFor()
  const row = name => list.getByRole('button', { name: new RegExp(name) })
  const menu = page.getByRole('menu')

  // A right click opens the menu and not the recording.
  await row('Design review').click({ button: 'right' })
  await menu.getByRole('menuitem', { name: 'Rename' }).click()
  await list.getByRole('textbox', { name: 'Recording title' }).fill('Design review, round 2')
  await page.keyboard.press('Enter')
  await row('Design review, round 2').waitFor()
  await main.getByRole('heading', { name: 'Weekly sync' }).waitFor()

  // The open recording keeps its dot until it is opened again.
  await row('Weekly sync').click({ button: 'right' })
  await menu.getByRole('menuitem', { name: 'Mark as unread' }).click()
  await row('Weekly sync').getByRole('img', { name: 'New' }).waitFor()
  await assertEventually(async () => (await api('GET', '/transcripts')).find(item => item.title === 'Weekly sync')?.opened === false,
    'the backend has Weekly sync not opened')

  // From the keyboard, Mark as read takes it away. The pointer goes aside first: an
  // item that comes up under it takes the focus back from the keys, as in any menu.
  // A closed menu stays mounted for its exit animation, so the two menus opened
  // above can both be there: a strict locator would fail on them.
  await assertEventually(async () => await menu.count() === 0, 'every menu has left', 30000)
  await page.mouse.move(900, 700)
  await row('Weekly sync').focus()
  await page.keyboard.press('Shift+F10')
  await menu.getByRole('menuitem', { name: 'Mark as read' }).waitFor()
  // The menu stands on its first item, or on itself when the pointer moved since the
  // key (Radix): down to Mark as read either way. Radix moves the focus in a timer,
  // which a window in the background runs late.
  const focused = () => page.evaluate(() => document.activeElement.textContent.trim())
  if (await focused() !== 'Rename') {
    await page.keyboard.press('ArrowDown')
    await assertEventually(async () => await focused() === 'Rename', 'Rename has the focus')
  }
  await page.keyboard.press('ArrowDown')
  await assertEventually(async () => await focused() === 'Mark as read', 'Mark as read has the focus')
  await page.keyboard.press('Enter')
  await assertEventually(async () => await row('Weekly sync').getByRole('img', { name: 'New' }).count() === 0,
    'the dot of Weekly sync is gone')
  await assertEventually(async () => (await api('GET', '/transcripts')).find(item => item.title === 'Weekly sync')?.opened === true,
    'the backend has Weekly sync opened')
  assert.strictEqual(await list.getByText('Design review, round 2').count(), 1)
})

test('the menu of two selected recordings transcribes both again in one go', async t => {
  const app = await startApp()
  t.after(app.stop)
  const { page } = app
  const main = page.getByRole('main', { name: 'Transcript' })
  const list = page.getByRole('complementary', { name: 'Recordings' })
  await main.getByRole('heading', { name: 'Weekly sync' }).waitFor()
  const row = name => list.getByRole('button', { name: new RegExp(name) })

  await row('Design review').click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] })
  await row('Design review').click({ button: 'right' })
  await page.getByRole('menu').getByRole('menuitem', { name: 'Transcribe again' }).click()
  const dialog = page.getByRole('dialog', { name: 'Transcribe 2 recordings again' })
  await dialog.getByRole('button', { name: 'Transcribe again' }).click()
  await dialog.waitFor({ state: 'detached' })

  // Queued in the order of the list, both leave it, and the open one is read only.
  await assertEventually(async () => {
    const { jobs } = await api('GET', '/queue')
    return jobs.map(job => `${job.kind} ${job.title}`).join(', ') === 'transcribe_again Weekly sync, transcribe_again Design review'
  }, 'the queue has both recordings, in the order of the list')
  // Each stays in its place as a job's row: no recording's row is left of them.
  await list.getByRole('button', { name: /(Waiting|Paused|Transcribing) Design review$/ }).waitFor()
  await list.getByRole('button', { name: /(Waiting|Paused|Transcribing) Weekly sync$/ }).waitFor()
  // A recording's row is one without buttons of its own; both rows have them now.
  const recordingRows = list.locator('li:not(:has([data-row-actions])) button', { hasText: /Design review|Weekly sync/ })
  await assertEventually(async () => await recordingRows.count() === 0, 'the list has no recording row of them left')
  await main.getByText(/^Waiting to be transcribed again/).waitFor()
})
