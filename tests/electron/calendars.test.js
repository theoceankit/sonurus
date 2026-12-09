// Calendars of an address (electron/calendars.js): main keeps the address encrypted in
// app-state.json and fetches the feed itself; the backend gets the feed or why it
// failed, never the address. Neither does the log.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

const ROOT = path.resolve(__dirname, '..', '..')
const { createCalendars, fetchFeed, normalizeAddress, REFRESH_MS, MAX_FEED_BYTES } = require(path.join(ROOT, 'electron', 'calendars.js'))

const ADDRESS = 'https://calendar.example.com/private-5f3e9a/basic.ics'
const FEED = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nX-WR-CALNAME:Work\r\nEND:VCALENDAR\r\n'

function statePath(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sonorus-calendars-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return path.join(dir, 'app-state.json')
}

// Reverses the text, so a stored address is not the address. As Electron on Linux, the
// basic_text fallback is not available until plain text encryption is allowed.
const safeStorage = (available = true, backend = 'gnome_libsecret') => ({
  plain: false,
  isEncryptionAvailable() { return available || (backend === 'basic_text' && this.plain) },
  setUsePlainTextEncryption(use) { this.plain = use },
  getSelectedStorageBackend: () => backend,
  encryptString: text => Buffer.from(`enc:${[...text].reverse().join('')}`),
  decryptString: buffer => {
    const text = buffer.toString()
    if (!text.startsWith('enc:')) throw new Error('cannot decrypt')
    return [...text.slice(4)].reverse().join('')
  },
})

// The backend: calendars by id, every request recorded.
function backend() {
  const calendars = new Map()
  const requests = []
  let next = 1
  const request = async (method, route, body) => {
    requests.push({ method, route, body })
    const fail = status => { const e = new Error(`${method} ${route}: ${status}`); e.status = status; throw e }
    if (method === 'GET' && route === '/calendars') return [...calendars.values()]
    if (method === 'POST' && route === '/calendars') {
      if (body.kind === 'file' && !body.feed.startsWith('BEGIN:VCALENDAR')) fail(422)
      const calendar = { id: `c${next++}`, kind: body.kind, name: body.name ?? '', error: null, refreshed_at: null, events: 0 }
      calendars.set(calendar.id, calendar)
      return calendar
    }
    const m = route.match(/^\/calendars\/([^/]+)(\/\w+)?$/)
    const calendar = m && calendars.get(m[1])
    if (!calendar) fail(404)
    if (method === 'DELETE') { calendars.delete(calendar.id); return null }
    if (m[2] === '/feed') {
      if (!body.feed.startsWith('BEGIN:VCALENDAR')) { calendar.error = 'The address did not give a calendar'; fail(422) }
      Object.assign(calendar, { error: null, refreshed_at: 'now', events: 3 })
    }
    if (m[2] === '/failure') calendar.error = body.error
    if (m[2] === '/refresh') calendar.refreshed_at = 'now'
    return calendar
  }
  return { calendars, requests, request }
}

function response(body, { status = 200, headers = {} } = {}) {
  return new Response(body, { status, headers })
}

function setup(t, { fetch = async () => response(FEED), storage = safeStorage(), state = statePath(t), platform = 'linux' } = {}) {
  const server = backend()
  const lines = []
  const fetched = []
  const timers = []
  const calendars = createCalendars({
    request: server.request,
    fetch: async (url, options) => { fetched.push(url); return fetch(url, options) },
    safeStorage: storage,
    platform,
    statePath: state,
    log: line => lines.push(line),
    setInterval: (fn, ms) => { timers.push({ fn, ms }); return timers.length },
    clearInterval: () => {},
  })
  return { calendars, server, lines, fetched, timers, state }
}

function noAddressIn(t, { server, lines, state }) {
  for (const r of server.requests) assert.doesNotMatch(JSON.stringify(r), /example\.com|private-5f3e9a/)
  for (const line of lines) assert.doesNotMatch(line, /example\.com|private-5f3e9a/)
  assert.doesNotMatch(fs.readFileSync(state, 'utf8'), /example\.com|private-5f3e9a/)
}

// ── Addresses ────────────────────────────────────────────────────────────────

test('webcal addresses are fetched over https', () => {
  assert.deepEqual(normalizeAddress('webcal://calendar.example.com/a.ics'), { url: 'https://calendar.example.com/a.ics' })
  assert.deepEqual(normalizeAddress(' WEBCALS://calendar.example.com/a.ics '), { url: 'https://calendar.example.com/a.ics' })
  assert.deepEqual(normalizeAddress('http://calendar.example.com/a.ics'), { url: 'http://calendar.example.com/a.ics' })
})

test('only http and https addresses are taken', () => {
  for (const address of ['', 'calendar.example.com/a.ics', 'file:///etc/passwd', 'ftp://example.com/a.ics', 'javascript:alert(1)', 'https://']) {
    assert.ok(normalizeAddress(address).error, address)
  }
})

// ── Adding ───────────────────────────────────────────────────────────────────

test('adding an address stores it encrypted and fetches the feed at once', async t => {
  const s = setup(t)
  const result = await s.calendars.addUrl(ADDRESS)
  assert.equal(result.calendar.id, 'c1')
  assert.equal(result.calendar.refreshed_at, 'now')
  assert.deepEqual(s.fetched, [ADDRESS])
  assert.deepEqual(s.server.requests.map(r => [r.method, r.route]), [
    ['POST', '/calendars'], ['GET', '/calendars'], ['PUT', '/calendars/c1/feed'], ['GET', '/calendars'],
  ])
  assert.deepEqual(s.server.requests[0].body, { kind: 'url', name: null })
  assert.equal(s.server.requests[2].body.feed, FEED)
  noAddressIn(t, s)
})

test('a name given goes to the backend', async t => {
  const s = setup(t)
  await s.calendars.addUrl(ADDRESS, '  Team  ')
  assert.deepEqual(s.server.requests[0].body, { kind: 'url', name: 'Team' })
})

test('an address is not added without encryption', async t => {
  const s = setup(t, { storage: safeStorage(false) })
  const result = await s.calendars.addUrl(ADDRESS)
  assert.match(result.error, /keyring|keep the address/i)
  assert.deepEqual(s.server.requests, [])
  assert.deepEqual(s.fetched, [])
})

test('basic_text encryption on Linux without a keyring is allowed', async t => {
  const storage = safeStorage(false, 'basic_text')
  const s = setup(t, { storage })
  assert.ok((await s.calendars.addUrl(ADDRESS)).calendar)
  assert.equal(storage.plain, true)
  noAddressIn(t, s)
})

test('without a keyring elsewhere an address is refused', async t => {
  const s = setup(t, { storage: safeStorage(false, 'basic_text'), platform: 'darwin' })
  assert.ok((await s.calendars.addUrl(ADDRESS)).error)
})

test('a wrong address is refused before anything is sent', async t => {
  const s = setup(t)
  assert.ok((await s.calendars.addUrl('file:///etc/hosts')).error)
  assert.deepEqual(s.server.requests, [])
})

test('an address that fails at once still adds the calendar, with the error', async t => {
  const s = setup(t, { fetch: async () => response('nope', { status: 404 }) })
  const result = await s.calendars.addUrl(ADDRESS)
  assert.equal(result.calendar.error, 'HTTP 404')
  assert.deepEqual(s.server.requests[2], { method: 'POST', route: '/calendars/c1/failure', body: { error: 'HTTP 404' } })
  noAddressIn(t, s)
})

test('a file is sent as text; one that is not a calendar is refused', async t => {
  const s = setup(t)
  assert.equal((await s.calendars.addFile(FEED)).calendar.kind, 'file')
  assert.deepEqual(s.server.requests[0].body, { kind: 'file', feed: FEED })
  assert.match((await s.calendars.addFile('<html>')).error, /not a calendar/i)
})

test('a file chosen again replaces the feed', async t => {
  const s = setup(t)
  const { calendar } = await s.calendars.addFile(FEED)
  await s.calendars.replaceFile(calendar.id, FEED)
  assert.deepEqual(s.server.requests.at(-1), { method: 'PUT', route: `/calendars/${calendar.id}/feed`, body: { feed: FEED } })
})

// ── Refreshing ───────────────────────────────────────────────────────────────

test('refresh fetches every address and reads every file again, one at a time', async t => {
  let running = 0
  let most = 0
  const s = setup(t, {
    fetch: async () => {
      running++; most = Math.max(most, running)
      await new Promise(resolve => setTimeout(resolve, 5))
      running--
      return response(FEED)
    },
  })
  await s.calendars.addUrl(ADDRESS)
  await s.calendars.addUrl('https://calendar.example.com/other.ics')
  await s.calendars.addFile(FEED)
  s.server.requests.length = 0
  s.fetched.length = 0
  await Promise.all([s.calendars.refresh(), s.calendars.refresh()])
  assert.equal(most, 1)
  assert.deepEqual(s.fetched.slice(0, 2), [ADDRESS, 'https://calendar.example.com/other.ics'])
  assert.ok(s.server.requests.some(r => r.route === '/calendars/c3/refresh'))
})

test('refresh of one calendar', async t => {
  const s = setup(t)
  await s.calendars.addUrl(ADDRESS)
  s.fetched.length = 0
  await s.calendars.refresh('c1')
  assert.deepEqual(s.fetched, [ADDRESS])
})

test('a failed fetch is reported without the address, and the events stay', async t => {
  let fail = false
  const s = setup(t, { fetch: async () => { if (fail) throw new TypeError(`net::ERR_NAME_NOT_RESOLVED ${ADDRESS}`); return response(FEED) } })
  await s.calendars.addUrl(ADDRESS)
  fail = true
  await s.calendars.refresh('c1')
  assert.deepEqual(s.server.requests.at(-1), { method: 'POST', route: '/calendars/c1/failure', body: { error: 'Could not connect' } })
  assert.equal(s.server.calendars.get('c1').events, 3)
  assert.ok(s.lines.some(line => line.includes('c1') && line.includes('Could not connect')))
  noAddressIn(t, s)
})

test('an address the backend does not know is forgotten; a calendar without its address says so', async t => {
  const state = statePath(t)
  const first = setup(t, { state })
  await first.calendars.addUrl(ADDRESS)
  // Another backend (a reset database): c1 is gone, c9 has no address here.
  const s = setup(t, { state })
  s.server.calendars.set('c9', { id: 'c9', kind: 'url', name: 'Lost', error: null, refreshed_at: null, events: 0 })
  await s.calendars.refresh()
  assert.deepEqual(s.fetched, [])
  assert.deepEqual(s.server.requests.at(-1), { method: 'POST', route: '/calendars/c9/failure', body: { error: 'Address is missing, add the calendar again' } })
  assert.doesNotMatch(fs.readFileSync(state, 'utf8'), /c1/)
})

test('an address that cannot be decrypted (another keyring) counts as missing', async t => {
  const state = statePath(t)
  fs.writeFileSync(state, JSON.stringify({ calendarUrls: { c1: Buffer.from('garbage').toString('base64') } }))
  const s = setup(t, { state })
  s.server.calendars.set('c1', { id: 'c1', kind: 'url', name: 'Work', error: null, refreshed_at: null, events: 0 })
  await s.calendars.refresh('c1')
  assert.deepEqual(s.fetched, [])
  assert.equal(s.server.calendars.get('c1').error, 'Address is missing, add the calendar again')
})

test('start refreshes at once and then every 15 minutes', async t => {
  const s = setup(t)
  await s.calendars.addUrl(ADDRESS)
  s.fetched.length = 0
  await s.calendars.start()
  assert.deepEqual(s.fetched, [ADDRESS])
  assert.equal(REFRESH_MS, 15 * 60 * 1000)
  assert.equal(s.timers.length, 1)
  assert.equal(s.timers[0].ms, REFRESH_MS)
  await s.timers[0].fn()
  assert.deepEqual(s.fetched, [ADDRESS, ADDRESS])
})

test('without calendars nothing is fetched', async t => {
  const s = setup(t)
  await s.calendars.start()
  await s.calendars.refresh()
  assert.deepEqual(s.fetched, [])
})

test('a backend that is down leaves refresh quiet', async t => {
  const s = setup(t)
  s.server.request = async () => { throw new Error('ECONNREFUSED') }
  const calendars = createCalendars({ request: s.server.request, fetch: async () => response(FEED), safeStorage: safeStorage(),
    statePath: s.state, log: () => {}, setInterval: () => 0, clearInterval: () => {} })
  await calendars.refresh()
})

// ── Removing ─────────────────────────────────────────────────────────────────

test('remove deletes the calendar and forgets the address', async t => {
  const s = setup(t)
  await s.calendars.addUrl(ADDRESS)
  assert.deepEqual(await s.calendars.remove('c1'), {})
  assert.equal(s.server.calendars.size, 0)
  assert.deepEqual(JSON.parse(fs.readFileSync(s.state, 'utf8')).calendarUrls, {})
})

// ── Fetching ─────────────────────────────────────────────────────────────────

test('fetchFeed reads the text', async () => {
  assert.deepEqual(await fetchFeed(ADDRESS, { fetch: async () => response(FEED) }), { feed: FEED })
})

test('fetchFeed reports the status of a refusal', async () => {
  assert.deepEqual(await fetchFeed(ADDRESS, { fetch: async () => response('x', { status: 403 }) }), { error: 'HTTP 403' })
})

test('fetchFeed gives up after the timeout', async () => {
  const hang = (_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
  })
  assert.deepEqual(await fetchFeed(ADDRESS, { fetch: hang, timeoutMs: 10 }), { error: 'Timed out' })
})

test('fetchFeed refuses a feed over the limit, said or streamed', async () => {
  assert.equal(MAX_FEED_BYTES, 20 * 1024 * 1024)
  const said = async () => response('x', { headers: { 'content-length': String(MAX_FEED_BYTES + 1) } })
  assert.deepEqual(await fetchFeed(ADDRESS, { fetch: said }), { error: 'Too large' })
  const streamed = async () => response('x'.repeat(2000))
  assert.deepEqual(await fetchFeed(ADDRESS, { fetch: streamed, maxBytes: 1000 }), { error: 'Too large' })
})

test('fetchFeed refuses a redirect away from http', async () => {
  const redirected = async () => {
    const r = response(FEED)
    Object.defineProperty(r, 'url', { value: 'file:///etc/hosts' })
    return r
  }
  assert.deepEqual(await fetchFeed(ADDRESS, { fetch: redirected }), { error: 'Could not connect' })
})
