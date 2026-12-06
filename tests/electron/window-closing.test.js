// Main asks the page to save what waits before the window goes, and waits for it.
const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('events')
const path = require('path')

const ROOT = path.resolve(__dirname, '..', '..')
const { askWindowToFinish } = require(path.join(ROOT, 'electron', 'window-closing.js'))

function fakeWindow({ answer = true, destroyed = false } = {}) {
  const ipc = new EventEmitter()
  const sent = []
  const ids = []
  const webContents = {
    send: (channel, id) => {
      sent.push(channel)
      ids.push(id)
      if (answer) setTimeout(() => ipc.emit('window-closing-done', { sender: webContents }, id), 5)
    },
  }
  return { ipc, sent, ids, win: { webContents, isDestroyed: () => destroyed } }
}

// The page, as electron/ipc-sender.js tells it; here, its own webContents.
const fromPage = win => event => event.sender === win.webContents

test('waits for the page to answer', async () => {
  const { ipc, sent, win } = fakeWindow()
  const started = Date.now()
  await askWindowToFinish(win, { ipc, fromPage: fromPage(win), timeoutMs: 5000 })
  assert.deepEqual(sent, ['window-closing'])
  assert.ok(Date.now() - started < 1000)
  assert.equal(ipc.listenerCount('window-closing-done'), 0)
})

test('a page that never answers is waited for only a while', async () => {
  const { ipc, win } = fakeWindow({ answer: false })
  const started = Date.now()
  await askWindowToFinish(win, { ipc, fromPage: fromPage(win), timeoutMs: 50 })
  assert.ok(Date.now() - started >= 45)
  assert.equal(ipc.listenerCount('window-closing-done'), 0)
})

test('an answer from another page or to another ask does not count', async () => {
  const { ipc, ids, win } = fakeWindow({ answer: false })
  const asked = askWindowToFinish(win, { ipc, fromPage: event => event.sender === win.webContents && event.page !== false, timeoutMs: 80 })
  const started = Date.now()
  const [id] = ids
  ipc.emit('window-closing-done', { sender: {} }, id)
  ipc.emit('window-closing-done', { sender: win.webContents }, id + 1)
  ipc.emit('window-closing-done', { sender: win.webContents, page: false }, id)
  await asked
  assert.ok(Date.now() - started >= 70)
})

test('a window already gone is not asked', async () => {
  const { ipc, sent, win } = fakeWindow({ destroyed: true })
  await askWindowToFinish(win, { ipc, fromPage: fromPage(win) })
  await askWindowToFinish(null, { ipc, fromPage: () => true })
  assert.deepEqual(sent, [])
})
