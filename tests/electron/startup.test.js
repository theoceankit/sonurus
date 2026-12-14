// The start of the app (electron/startup.js): the window first, the backend beside it,
// and what needs the backend only once it answers.
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const ROOT = path.resolve(__dirname, '..', '..')
const { createStartup } = require(path.join(ROOT, 'electron', 'startup.js'))

class RefusedError extends Error {}

// A backend whose start the test ends by hand, and a log of what happened in which order.
function setup({ platform = 'linux', quitting = false } = {}) {
  const steps = []
  let finishBackend
  let failBackend
  const startup = createStartup({
    platform,
    createWindow: () => steps.push('window'),
    watchTaskbar: async () => { steps.push('taskbar') },
    startBackend: () => {
      steps.push('backend')
      return new Promise((resolve, reject) => { finishBackend = resolve; failBackend = reject })
    },
    // The page's signal comes first, so it may load its data meanwhile.
    onReady: async () => { steps.push(startup.isReady() ? 'ready' : 'ready before the signal') },
    isRefusal: err => err instanceof RefusedError,
    showError: (title, text) => steps.push({ title, text }),
    quitNow: () => steps.push('quit'),
    quitting: () => quitting,
    logPath: '/data/sonorus.log',
  })
  return { startup, steps, finish: () => finishBackend(), fail: err => failBackend(err) }
}

const settle = () => new Promise(resolve => setImmediate(resolve))

test('the window is made before the backend has started', async () => {
  const { startup, steps } = setup()
  const run = startup.run()
  await settle()
  assert.deepEqual(steps, ['window', 'backend'])
  assert.equal(startup.isReady(), false)
  void run
})

test('ready only once the backend answers; the tray, events and calendars come after', async () => {
  const { startup, steps, finish } = setup()
  let ready = false
  void startup.ready.then(() => { ready = true })
  const run = startup.run()
  await settle()
  assert.equal(ready, false)
  assert.ok(!steps.includes('ready'))
  finish()
  await run
  await settle()
  assert.equal(ready, true)
  assert.deepEqual(steps, ['window', 'backend', 'ready'])
})

test('on Windows the taskbar is watched while the backend starts', async () => {
  const { startup, steps, finish } = setup({ platform: 'win32' })
  const run = startup.run()
  await settle()
  assert.deepEqual(steps, ['window', 'backend', 'taskbar'])
  finish()
  await run
  assert.deepEqual(steps, ['window', 'backend', 'taskbar', 'ready'])
})

test('a backend that fails to start: the same dialog as before, then quit', async () => {
  const { startup, steps, fail } = setup()
  const run = startup.run()
  await settle()
  fail(new Error('exited with code 1'))
  await run
  assert.equal(startup.isReady(), false)
  assert.deepEqual(steps, [
    'window',
    'backend',
    {
      title: 'Sonorus — backend error',
      text: 'Failed to start the backend:\nexited with code 1\n\nCheck /data/sonorus.log for details.',
    },
    'quit',
  ])
})

test('a backend refused (not ours, the database): its own message, then quit', async () => {
  const { startup, steps, fail } = setup()
  const run = startup.run()
  await settle()
  fail(new RefusedError('Port 8000 is taken by another backend.'))
  await run
  assert.deepEqual(steps.slice(2), [
    { title: 'Sonorus — backend error', text: 'Port 8000 is taken by another backend.' },
    'quit',
  ])
})

test('a start that fails because the user quit meanwhile shows no dialog', async () => {
  const { startup, steps, fail } = setup({ quitting: true })
  const run = startup.run()
  await settle()
  fail(new Error('exited with code null'))
  await run
  assert.deepEqual(steps, ['window', 'backend'])
})

test('ready is pending for good when the backend never starts', async () => {
  const { startup, fail } = setup()
  let ready = false
  void startup.ready.then(() => { ready = true })
  const run = startup.run()
  await settle()
  fail(new Error('timed out'))
  await run
  await settle()
  assert.equal(ready, false)
})
