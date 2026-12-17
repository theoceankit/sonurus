'use strict'

// How the app starts and stops its backend process (electron/backend-process.js):
// uvicorn with a bounded graceful shutdown, a stdin pipe as the lifeline, and on
// quit a wait for the process with SIGKILL when it does not end in time.

const test   = require('node:test')
const assert = require('node:assert/strict')
const fs     = require('fs')
const path   = require('path')
const { spawn } = require('child_process')

const ROOT = path.resolve(__dirname, '..', '..')
const { QUIT_KILL_AFTER_MS, responseError, stopChild, uvicornArgs } = require(path.join(ROOT, 'electron', 'backend-process.js'))
const source = name => fs.readFileSync(path.join(ROOT, 'electron', name), 'utf8')

const posix = process.platform !== 'win32'

function child(t, script) {
  const proc = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'ignore'] })
  t.after(() => { if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL') })
  // Ready once it printed: its SIGTERM handler is in place by then.
  return new Promise(resolve => proc.stdout.once('data', () => resolve(proc)))
}

test('the backend runs uvicorn with a graceful shutdown of at most 5 s', () => {
  const args = uvicornArgs()
  assert.deepEqual(args.slice(0, 3), ['-m', 'uvicorn', 'app.api.main:app'])
  assert.equal(args[args.indexOf('--timeout-graceful-shutdown') + 1], '5')
  assert.equal(args[args.indexOf('--port') + 1], '8000')
  // The same arguments the Python tests start a real backend with.
  assert.deepEqual(args, JSON.parse(source('backend-args.json')).uvicorn)
})

test('on quit the backend gets 10 s before SIGKILL', () => {
  assert.equal(QUIT_KILL_AFTER_MS, 10000)
})

test('stopChild resolves as soon as an obedient process ends', { skip: !posix }, async t => {
  const proc = await child(t, "console.log('up'); setInterval(() => {}, 1000)")
  const started = Date.now()
  await stopChild(proc, { killAfterMs: 5000 })
  assert.equal(proc.signalCode, 'SIGTERM')
  assert.ok(Date.now() - started < 2000)
})

test('stopChild kills a process that ignores SIGTERM once the time is up', { skip: !posix }, async t => {
  const proc = await child(t, "process.on('SIGTERM', () => {}); console.log('up'); setInterval(() => {}, 1000)")
  const started = Date.now()
  await stopChild(proc, { killAfterMs: 300 })
  assert.equal(proc.signalCode, 'SIGKILL')
  assert.ok(Date.now() - started < 3000)
})

test('stopChild of a process that already ended resolves at once', async t => {
  const proc = await child(t, "console.log('up')")
  await new Promise(resolve => proc.once('exit', resolve))
  await stopChild(proc, { killAfterMs: 5000 })
  await stopChild(null, { killAfterMs: 5000 })
})

test('the backend is started with its lifeline on stdin', () => {
  const backend = source('backend.js')
  assert.match(backend, /uvicornArgs\(\)/)
  assert.match(backend, /stdio: \['pipe', 'pipe', 'pipe'\]/)
  assert.match(backend, /SONORUS_LIFELINE: 'stdin'/)
})

test('quitting waits for the backend to end', () => {
  const main = source('main.js')
  const willQuit = main.slice(main.indexOf("app.on('will-quit'"))
  assert.match(willQuit, /event\.preventDefault\(\)[\s\S]*?stopBackend\(\)[\s\S]*?setImmediate\(\(\) => app\.quit\(\)\)/)
  assert.match(source('backend.js'), /stopChild\(child, \{ killAfterMs: QUIT_KILL_AFTER_MS \}\)/)
})

test('an error answer carries its status and the backend message for the user', () => {
  const err = responseError('PATCH', '/audio/recording/sources/mic', 400, '{"detail": "No such device", "code": "x"}')
  assert.equal(err.message, 'PATCH /audio/recording/sources/mic: 400')
  assert.equal(err.status, 400)
  assert.equal(err.detail, 'No such device')
})

test('an error answer without a message has no detail', () => {
  assert.equal(responseError('GET', '/x', 500, 'Internal Server Error').detail, null)
  assert.equal(responseError('GET', '/x', 422, '{"detail": [{"msg": "bad"}]}').detail, null)
  assert.equal(responseError('GET', '/x', 404, '').detail, null)
})

test('backendRequest rejects with responseError', () => {
  assert.match(source('backend.js'), /reject\(responseError\(method, route, res\.statusCode, text\)\)/)
})
