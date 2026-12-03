const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const ELECTRON_DIR = path.join(__dirname, '..', '..', 'electron')
const read = rel => fs.readFileSync(path.join(ELECTRON_DIR, rel), 'utf8')

// The app needs no HuggingFace token: the diarization model ships with it and
// every model it downloads is public. Neither the backend's start nor the
// settings carry one; a token an earlier version saved in settings.json is ignored.

test('the backend Electron starts gets no HF_TOKEN', () => {
  assert.doesNotMatch(read('backend.js'), /HF_TOKEN/)
})

test('startBackend and restartBackend take no token', () => {
  const backend = read('backend.js')
  assert.match(backend, /async function startBackend\(\)/)
  assert.match(backend, /async function restartBackend\(\)/)
})

test('the settings have no token', () => {
  const main = read('main.js')
  assert.doesNotMatch(main, /savedHfToken/)
  assert.doesNotMatch(main, /hfToken/)
})
