'use strict'

// The search of the title bar on the seeded library: Ctrl K, a word said in the older
// recording, its paragraph opened and marked, Back to where the search started with the
// query still in the field; then a word of a note, opened in the Notes tab.

const test   = require('node:test')
const assert = require('node:assert/strict')
const { startApp, api } = require('./harness')

test('a match opens at its place, and Back comes back with the query kept', async t => {
  const app = await startApp()
  t.after(app.stop)
  const { page } = app
  const main = page.getByRole('main', { name: 'Transcript' })
  await main.getByRole('heading', { name: 'Weekly sync' }).waitFor()

  await page.keyboard.press('Control+k')
  const field = page.getByRole('combobox', { name: 'Search transcripts' })
  await field.waitFor()
  await field.fill('empty state')
  const design = page.getByRole('group', { name: 'Design review' })
  await design.getByRole('option').first().waitFor()
  await design.getByRole('option').filter({ hasText: 'Anna Petrova' }).click()

  await main.getByRole('heading', { name: 'Design review' }).waitFor()
  const paragraph = main.locator('[data-segment-start="4"]')
  await paragraph.and(page.locator('[data-located]')).waitFor()
  assert.equal(await paragraph.evaluate(element => element === document.activeElement), true, 'the paragraph has the focus')

  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await main.getByRole('heading', { name: 'Weekly sync' }).waitFor()
  assert.equal(await page.getByRole('searchbox', { name: 'Search transcripts' }).inputValue(), 'empty state')
})

test('a match in a note opens the Notes tab at its paragraph', async t => {
  const app = await startApp()
  t.after(app.stop)
  const { page } = app
  const { id } = (await api('GET', '/transcripts')).find(item => item.title === 'Design review')
  await api('PUT', `/transcripts/${id}/note`, { content: { type: 'doc', content: [
    { type: 'paragraph', content: [{ type: 'text', text: 'Options for the home screen' }] },
    { type: 'paragraph', content: [{ type: 'text', text: 'Mark drafts the onboarding copy' }] },
  ] } })

  const main = page.getByRole('main', { name: 'Transcript' })
  await main.getByRole('heading', { name: 'Weekly sync' }).waitFor()
  await page.getByRole('searchbox', { name: 'Search transcripts' }).click()
  await page.getByRole('combobox', { name: 'Search transcripts' }).fill('onboarding')
  await page.getByRole('group', { name: 'Design review' }).getByRole('option').filter({ hasText: 'Note' }).click()

  const inspector = page.getByRole('region', { name: 'Inspector' })
  await inspector.getByRole('tab', { name: 'Notes', selected: true }).waitFor()
  // The mark is a box laid over the block, outside the editor's own document.
  const mark = inspector.locator('[data-located-mark]')
  await mark.waitFor({ state: 'attached' })
  const block = inspector.getByRole('paragraph').filter({ hasText: 'Mark drafts the onboarding copy' })
  const [over, under] = await Promise.all([mark.boundingBox(), block.boundingBox()])
  assert.ok(over && under && over.y <= under.y && over.y + over.height >= under.y + under.height && over.height - under.height < 10, 'the mark covers the block')
})
