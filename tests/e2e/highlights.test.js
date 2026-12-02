'use strict'

// Words selected across two turns, highlighted with a comment through Comment on the
// selection bar, are still highlighted, with the comment, after the app starts again.

const test   = require('node:test')
const assert = require('node:assert')
const { startApp, assertEventually, api } = require('./harness')

test('a highlight with a comment across two turns survives a restart', async t => {
  const app = await startApp()
  t.after(app.stop)
  let page = app.page
  const recording = 'Weekly sync'
  const highlightsOf = async () => {
    const { id } = (await api('GET', '/transcripts')).find(item => item.title === recording)
    return api('GET', `/transcripts/${id}/highlights`)
  }
  const main = () => page.getByRole('main', { name: 'Transcript' })
  await main().getByRole('heading', { name: recording }).waitFor()

  // A drag from inside the first word of one paragraph to inside the last word of the
  // next one, another speaker's: the highlight takes both words whole. The button stays
  // down until the selection has reached the end, as in the test of Quote.
  const first = 'The installers are ready for testing.'
  const last = 'I can check them on my laptop today.'
  const from = await main().getByText(first).boundingBox()
  const to = await main().getByText(last).boundingBox()
  await page.mouse.move(from.x + 4, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(to.x + to.width - 8, to.y + to.height * 0.75, { steps: 5 })
  let nudge = 0
  await assertEventually(async () => {
    if (await page.evaluate(() => String(window.getSelection()).includes('I can check them on my laptop tod'))) return true
    await page.mouse.move(to.x + to.width - 8 - (++nudge % 2), to.y + to.height * 0.75)
    return false
  }, 'the selection reaches the end of the drag')
  await page.mouse.up()
  await page.getByRole('toolbar', { name: 'Selected text' }).getByRole('button', { name: 'Comment' }).click()

  const field = page.getByRole('dialog', { name: 'Highlight' }).getByRole('textbox', { name: 'Comment' })
  await field.waitFor()
  await field.fill('Who tests on Windows?\nAsk Lena.')
  await page.getByRole('dialog', { name: 'Highlight' }).getByRole('button', { name: 'Save' }).click()
  await assertEventually(async () => (await highlightsOf())[0]?.comment === 'Who tests on Windows?\nAsk Lena.', 'the comment is saved')
  const [saved] = await highlightsOf()
  assert.equal(saved.pieces.length, 2, 'one highlight in a piece in each paragraph')

  page = await app.relaunch()
  await main().getByRole('heading', { name: recording }).waitFor()
  const marks = main().locator('mark')
  await assertEventually(async () => await marks.count() === 2, 'both pieces are marked again')
  assert.equal(await marks.nth(0).textContent(), first)
  assert.equal(await marks.nth(1).textContent(), last)
  await marks.nth(1).getByRole('img', { name: 'Comment' }).waitFor()
  await marks.nth(0).click()
  const card = page.getByRole('dialog', { name: 'Highlight' })
  await card.getByText('Who tests on Windows?').waitFor()
  await card.getByRole('button', { name: 'Remove highlight' }).click()
  await assertEventually(async () => await marks.count() === 0, 'Remove highlight takes it away')
  assert.deepEqual(await highlightsOf(), [])
})
