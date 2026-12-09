'use strict'

// The Electron app makes no request to third parties on its own. Chromium's
// spell checker downloads Hunspell dictionaries from Google at start-up on
// Windows and Linux unless the session has no spell checker languages.

const test   = require('node:test')
const assert = require('node:assert/strict')
const fs     = require('fs')
const path   = require('path')

const ROOT = path.resolve(__dirname, '..', '..')
const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8')

test('spell checking is off in the window and in the session', () => {
  const prefs = main.slice(main.indexOf('webPreferences: {'))
  assert.match(prefs.slice(0, prefs.indexOf('}')), /spellcheck:\s*false/)
  assert.match(main, /session\.defaultSession\.setSpellCheckerEnabled\(false\)/)
})

test('the session has no spell checker languages, so no dictionary is downloaded', () => {
  assert.match(main, /session\.defaultSession\.setSpellCheckerLanguages\(\[\]\)/)
  const ready = main.slice(main.indexOf('app.whenReady().then('))
  // Before anything else runs on ready: the window and the backend start later.
  assert.ok(ready.indexOf('setSpellCheckerLanguages([])') < ready.indexOf('startBackend('))
})

// Not fetched by the app: Third-party components in Settings hands this page to the
// user's browser on a click (electron/links.js), as a link of a note is.
const OPENED_IN_THE_BROWSER = new Set([
  'https://github.com/theoceankit/sonurus/blob/main/docs/third-party-components.md',
])

test('no crash reporter and no remote content in the app', () => {
  const sources = []
  const walk = dir => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) { if (e.name !== 'resources') walk(p) }
      else if (/\.(js|html|css)$/.test(e.name)) sources.push(p)
    }
  }
  walk(path.join(ROOT, 'electron'))
  for (const file of sources) {
    const src = fs.readFileSync(file, 'utf8')
    assert.doesNotMatch(src, /crashReporter/, file)
    // Only the local backend; the SVG namespace is an identifier, not a request.
    const urls = (src.match(/https?:\/\/[^\s'"`)]+/g) || [])
      .filter(u => !/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(u) && !u.startsWith('http://www.w3.org/'))
      .filter(u => !OPENED_IN_THE_BROWSER.has(u))
    assert.deepEqual(urls, [], file)
  }
})

// The one request main makes to an address of its own: the feed of a calendar the user
// added (electron/calendars.js), with nothing fetched while there is none.
test('main fetches nothing but the calendars the user added', () => {
  const sources = fs.readdirSync(path.join(ROOT, 'electron')).filter(f => f.endsWith('.js'))
  // Electron's net reaches out with the system's proxy; the global fetch of the other
  // files calls the local backend only (checked above: no other address in them).
  const fetching = sources.filter(f => /\bnet\.(fetch|request)\(/.test(
    fs.readFileSync(path.join(ROOT, 'electron', f), 'utf8')))
  assert.deepEqual(fetching, ['main.js'])
  const fetches = main.match(/net\.fetch\([^)]*\)/g)
  assert.deepEqual(fetches, ['net.fetch(url, options)'])
  const calendars = main.slice(main.indexOf('const calendars = createCalendars({'))
  assert.ok(calendars.indexOf('net.fetch(') < calendars.indexOf('})'))
})
