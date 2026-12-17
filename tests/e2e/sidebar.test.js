'use strict'

// The left panel: a row with a long title stays inside it, cut to fit, and the panel
// is dragged wider by its gap and opens at that width after a restart.

const test   = require('node:test')
const assert = require('node:assert')
const { startApp, assertEventually, api, savedSettings } = require('./harness')

const LONG_TITLE = '03 Final Meeting White Voices of the quarterly planning with the whole design team'

test('a row with a long title and several speakers stays inside the left panel, its title cut', async t => {
  const app = await startApp({ seed: 'full' })
  t.after(app.stop)
  const { page } = app
  const list = await api('GET', '/transcripts')
  const weekly = list.find(item => item.title === 'Weekly sync')
  await api('PATCH', `/transcripts/${weekly.id}`, { title: LONG_TITLE })

  const sidebar = page.getByRole('complementary', { name: 'Recordings' })
  const row = sidebar.getByRole('button', { name: new RegExp(LONG_TITLE) })
  await page.reload()
  await row.waitFor()

  const panel = await sidebar.locator(':scope > div').boundingBox()
  await assertEventually(async () => {
    const box = await row.boundingBox()
    return box.x + box.width <= panel.x + panel.width
  }, 'the row ends inside the panel')
  const { title, avatars } = await row.evaluate(button => {
    const span = button.querySelector('span:nth-child(2)')
    return { title: { client: span.clientWidth, scroll: span.scrollWidth }, avatars: button.lastElementChild.getBoundingClientRect().right <= button.getBoundingClientRect().right }
  })
  assert.ok(title.scroll > title.client, 'the title is cut')
  assert.ok(avatars, 'the speakers are all inside the row')
})

test('the sidebar is dragged wider by its gap, the long title shows more, and the width stays after a restart', async t => {
  const app = await startApp({ seed: 'full' })
  t.after(app.stop)
  let { page } = app
  const list = await api('GET', '/transcripts')
  const weekly = list.find(item => item.title === 'Weekly sync')
  await api('PATCH', `/transcripts/${weekly.id}`, { title: LONG_TITLE })
  await page.reload()

  const sidebar = () => page.getByRole('complementary', { name: 'Recordings' })
  const panelWidth = async () => (await sidebar().locator(':scope > div').boundingBox()).width
  const titleWidth = () => sidebar().getByRole('button', { name: new RegExp(LONG_TITLE) }).evaluate(button => button.querySelector('span:nth-child(2)').clientWidth)
  await sidebar().getByRole('button', { name: new RegExp(LONG_TITLE) }).waitFor()
  assert.strictEqual(await panelWidth(), 300)
  const before = await titleWidth()

  const gap = await page.getByRole('separator', { name: 'Resize sidebar' }).boundingBox()
  const x = gap.x + gap.width / 2
  const y = gap.y + gap.height / 2
  await page.mouse.move(x, y, { steps: 2 })
  await page.mouse.down()
  await page.mouse.move(x + 60, y, { steps: 5 })
  await page.mouse.up()
  assert.strictEqual(await panelWidth(), 360)
  assert.strictEqual(await titleWidth(), before + 60)
  await assertEventually(async () => savedSettings(app.dataDir).sidebarWidth === 360, 'the width is saved')

  page = await app.relaunch()
  await sidebar().getByRole('button', { name: new RegExp(LONG_TITLE) }).waitFor()
  assert.strictEqual(await panelWidth(), 360)
})
