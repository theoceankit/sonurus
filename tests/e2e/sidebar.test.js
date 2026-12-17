'use strict'

// The left panel: a row with a long title stays inside it, cut to fit.

const test   = require('node:test')
const assert = require('node:assert')
const { startApp, assertEventually, api } = require('./harness')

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
