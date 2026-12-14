'use strict'

// How soon the app notices its backend is up (electron/backend.js, waitForReady):
// /health is asked every READY_POLL_MS, so the window waits at most that long
// after the backend answers.

const test   = require('node:test')
const assert = require('node:assert/strict')
const fs     = require('fs')
const path   = require('path')

const source = fs.readFileSync(path.resolve(__dirname, '..', '..', 'electron', 'backend.js'), 'utf8')

test('the backend is asked whether it is up at least every 100 ms', () => {
  const match = source.match(/const READY_POLL_MS = (\d+)/)
  assert.ok(match, 'READY_POLL_MS is defined')
  assert.ok(Number(match[1]) <= 100, `polls every ${match[1]} ms`)
})

test('waitForReady waits READY_POLL_MS between its checks and no other time', () => {
  const body = source.slice(source.indexOf('async function waitForReady'), source.indexOf('// ── GPU acceleration'))
  assert.match(body, /await sleep\(READY_POLL_MS\)/)
  assert.doesNotMatch(body, /await sleep\(\d+\)\s*\n\s*\}\s*\n\s*throw/)
})
