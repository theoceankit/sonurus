'use strict'

// Words selected across two turns, highlighted with a comment through Comment on the
// selection bar, are still highlighted, with the comment, after the app starts again.

const test   = require('node:test')
const assert = require('node:assert')
const { startApp, assertEventually, api } = require('./harness')

// Presses on the left half of the first character of `start` and drags to the right
// half of the last character of `end`, until the selection holds `reached`; the button
// is left down. The drag ends on the text itself: the right end of the line is where
// the paragraph's bar of actions comes once the pointer is over it, and a drag ending
// there was seen to stop at the end of the paragraph before. If the selection still
// does not get there, the drag starts over, at most three times, and the failure tells
// where each one ended.
async function dragSelect(page, start, end, reached) {
  const charBox = (locator, which) => locator.evaluate((element, which) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    const texts = []
    while (walker.nextNode()) if (walker.currentNode.textContent.trim()) texts.push(walker.currentNode)
    const text = which === 'first' ? texts[0] : texts[texts.length - 1]
    const at = which === 'first' ? text.textContent.search(/\S/) : text.textContent.trimEnd().length - 1
    const range = document.createRange()
    range.setStart(text, at)
    range.setEnd(text, at + 1)
    const { x, y, width, height } = range.getBoundingClientRect()
    return { x, y, width, height }
  }, which)
  const attempts = []
  for (let attempt = 1; attempt <= 3; attempt++) {
    const from = await charBox(start, 'first')
    const to = await charBox(end, 'last')
    const target = { x: to.x + to.width * 0.75, y: to.y + to.height / 2 }
    await page.mouse.move(from.x + from.width * 0.25, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(target.x, target.y, { steps: 5 })
    let nudge = 0
    const done = await assertEventually(async () => {
      if (await page.evaluate(text => String(window.getSelection()).includes(text), reached)) return true
      await page.mouse.move(target.x - (++nudge % 2), target.y)
      return false
    }, 'the selection reaches the end of the drag', 2000).then(() => true, () => false)
    if (done) return
    attempts.push(await page.evaluate(({ x, y }) => {
      const selection = window.getSelection()
      const node = n => n ? (n.nodeType === Node.TEXT_NODE ? `text "${n.textContent.slice(0, 30)}"` : `<${n.tagName.toLowerCase()} class="${n.className}">`) : null
      const bar = document.querySelector('[role="toolbar"][aria-label="Paragraph"]')?.getBoundingClientRect()
      return {
        selection: String(selection).slice(-60),
        anchor: `${node(selection.anchorNode)} @ ${selection.anchorOffset}`,
        focus: `${node(selection.focusNode)} @ ${selection.focusOffset}`,
        pointer: { x, y, over: node(document.elementFromPoint(x, y)) },
        bar: bar ? { x: bar.x, y: bar.y, width: bar.width, height: bar.height } : null,
      }
    }, target))
    await page.mouse.up()
    await page.evaluate(() => window.getSelection().removeAllRanges())
    await page.mouse.move(0, 0)
  }
  throw new Error(`The selection did not reach "${reached}" in three drags:\n${JSON.stringify(attempts, null, 2)}`)
}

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

  // A drag across two paragraphs, another speaker's in the second, from the start of
  // the one to the end of the other: the highlight takes both whole. The button stays
  // down until the selection has reached the end, as in the test of Quote.
  const first = 'The installers are ready for testing.'
  const last = 'I can check them on my laptop today.'
  await dragSelect(page, main().getByText(first), main().getByText(last), 'I can check them on my laptop tod')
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
