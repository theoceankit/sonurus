'use strict'

// Recordings are pinned from their menu and from the header, put in another order
// in Pinned with the mouse and the keyboard, and stay so after a restart.
//
// Pins show before the backend has them: what follows them is awaited, never read at once.

const test   = require('node:test')
const assert = require('node:assert')
const { startApp, assertEventually, api } = require('./harness')

test('pinned recordings keep their order, set by dragging and by Alt with the arrows, after a restart', async t => {
  const app = await startApp({ seed: 'long' })
  t.after(app.stop)
  let { page } = app
  const sidebar = () => page.getByRole('complementary', { name: 'Recordings' })
  const pinned = () => sidebar().getByRole('region', { name: 'Pinned' })
  // A row is named by its dot, its title and its speakers' initials; its title is its second span.
  const row = (scope, name) => scope.getByRole('button', { name: new RegExp(`(^|New )${name} `) })
  const TITLE = 'span:nth-child(2)'
  const order = async () => pinned().getByRole('listitem').getByRole('button')
    .evaluateAll((buttons, title) => buttons.map(button => button.querySelector(title)?.textContent), TITLE)
  const shows = async (titles, what) => assertEventually(async () => {
    if (await pinned().count() === 0) return false
    return JSON.stringify(await order()) === JSON.stringify(titles)
  }, what)
  await page.getByRole('main', { name: 'Transcript' }).getByRole('heading', { level: 1 }).waitFor()

  // From the menu of a row, one after another: each on top.
  for (const title of ['Design review', 'Weekly sync']) {
    await row(sidebar(), title).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Pin' }).click()
  }
  await shows(['Weekly sync', 'Design review'], 'two pinned from the menu')

  // From the header of the open recording.
  await row(sidebar(), 'Long meeting').click()
  const main = page.getByRole('main', { name: 'Transcript' })
  await main.getByRole('heading', { name: 'Long meeting' }).waitFor()
  await main.getByRole('button', { name: 'Pin', exact: true }).first().click()
  await shows(['Long meeting', 'Weekly sync', 'Design review'], 'the open one pinned from the header')
  await main.getByRole('button', { name: 'Unpin', exact: true }).first().waitFor()

  // Dragged onto the upper half of the top row: it goes first.
  const top = row(pinned(), 'Long meeting')
  const box = await top.boundingBox()
  await row(pinned(), 'Design review').dragTo(top, { targetPosition: { x: box.width / 2, y: 2 } })
  await shows(['Design review', 'Long meeting', 'Weekly sync'], 'the dragged row on top')

  // A step down from the keyboard, the focus staying on the row.
  await row(pinned(), 'Design review').focus()
  await page.keyboard.press('Alt+ArrowDown')
  await shows(['Long meeting', 'Design review', 'Weekly sync'], 'a step down with Alt+Down')
  assert.strictEqual(await page.evaluate(title => document.activeElement?.querySelector(title)?.textContent, TITLE), 'Design review')

  // The backend has the same order, and the window shows it after a restart.
  await assertEventually(async () => {
    const list = await api('GET', '/transcripts')
    const ids = list.filter(item => item.pinned !== null).sort((a, b) => a.pinned - b.pinned).map(item => item.title)
    return JSON.stringify(ids) === JSON.stringify(['Long meeting', 'Design review', 'Weekly sync'])
  }, 'the backend has the order')
  page = await app.relaunch()
  await page.getByRole('main', { name: 'Transcript' }).getByRole('heading', { level: 1 }).waitFor()
  await shows(['Long meeting', 'Design review', 'Weekly sync'], 'the order after a restart')

  // Unpinned, it goes back to the section of its date.
  await row(pinned(), 'Weekly sync').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Unpin' }).click()
  await shows(['Long meeting', 'Design review'], 'one unpinned')
  await row(sidebar().getByRole('region', { name: 'This week' }), 'Weekly sync').waitFor()
})
