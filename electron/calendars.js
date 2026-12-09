// Calendars of an address (docs/services/CalendarService.md). The address is a secret
// (a private Google or Outlook link gives the calendar to whoever has it), so main
// keeps it, encrypted with safeStorage in app-state.json (calendarUrls: {id: base64}),
// and fetches the feed itself. The backend gets the feed (PUT /calendars/{id}/feed) or
// why it could not be fetched (POST /calendars/{id}/failure), never the address; the
// log gets the calendar's id and the error. Calendars of a file have no address: the
// backend keeps their copy and reads it again on refresh.
//
// Refreshed once the backend is up, every REFRESH_MS while the app runs (in the tray
// too) and when the user asks; one calendar at a time. No calendar, no request.
const { readAppState, updateAppState } = require('./app-state')

const REFRESH_MS = 15 * 60 * 1000
const TIMEOUT_MS = 30 * 1000
const MAX_FEED_BYTES = 20 * 1024 * 1024

const ADDRESS_MISSING = 'Address is missing, add the calendar again'
const NO_ENCRYPTION = 'Sonorus cannot keep the address safe on this computer: the system keyring is not available'
const NOT_A_CALENDAR_FILE = 'The file is not a calendar'

// { url } for an address the app may fetch, else { error }. webcal is how calendar
// apps are handed a feed; it is https underneath.
function normalizeAddress(input) {
  const text = String(input ?? '').trim()
  let url
  try {
    url = new URL(text.replace(/^webcals?:\/\//i, 'https://'))
  } catch {
    return { error: 'Enter a web address: https, http or webcal' }
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || !url.hostname) {
    return { error: 'Enter a web address: https, http or webcal' }
  }
  return { url: url.href }
}

// { feed } or { error } with a short reason that never holds the address: the error
// of a network stack may quote it.
async function fetchFeed(url, { fetch, timeoutMs = TIMEOUT_MS, maxBytes = MAX_FEED_BYTES }) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(url, { signal: controller.signal, redirect: 'follow', cache: 'no-store' })
    // A redirect may only lead to another web address.
    if (response.url && !/^https?:/i.test(response.url)) return { error: 'Could not connect' }
    if (!response.ok) return { error: `HTTP ${response.status}` }
    const said = Number(response.headers.get('content-length'))
    if (said > maxBytes) return { error: 'Too large' }
    const reader = response.body?.getReader()
    if (!reader) return { feed: '' }
    const chunks = []
    let size = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) {
        controller.abort()
        return { error: 'Too large' }
      }
      chunks.push(value)
    }
    return { feed: new TextDecoder('utf-8').decode(Buffer.concat(chunks)) }
  } catch (err) {
    return { error: err?.name === 'AbortError' || controller.signal.aborted ? 'Timed out' : 'Could not connect' }
  } finally {
    clearTimeout(timer)
  }
}

// request(method, route, body) → the backend's JSON answer; throws with .status on a
// refusal. fetch: Electron's net.fetch (the system's proxy and certificates).
function createCalendars({ request, fetch, safeStorage, statePath, log, setInterval, clearInterval, platform = process.platform }) {
  // Linux without a keyring: Electron falls back to a fixed key (basic_text), which it
  // reports as unavailable until plain text encryption is allowed. The address is then
  // only hidden, as docs/privacy.md says; elsewhere no encryption means no address.
  function canEncrypt() {
    if (safeStorage.isEncryptionAvailable()) return true
    if (platform !== 'linux' || safeStorage.getSelectedStorageBackend?.() !== 'basic_text') return false
    safeStorage.setUsePlainTextEncryption?.(true)
    return safeStorage.isEncryptionAvailable()
  }

  let timer = null
  // One refresh after another: the user's Refresh waits for the timer's.
  let chain = Promise.resolve()
  const serial = task => {
    const run = chain.then(task, task)
    chain = run.catch(() => {})
    return run
  }

  const addresses = () => readAppState(statePath).calendarUrls ?? {}
  const setAddress = (id, encrypted) => updateAppState(statePath, state => {
    const urls = { ...(state.calendarUrls ?? {}) }
    if (encrypted === null) delete urls[id]
    else urls[id] = encrypted
    return { ...state, calendarUrls: urls }
  })
  const forgetAddresses = keep => updateAppState(statePath, state => ({
    ...state,
    calendarUrls: Object.fromEntries(Object.entries(state.calendarUrls ?? {}).filter(([id]) => keep.has(id))),
  }))

  function address(id) {
    const stored = addresses()[id]
    if (!stored || !canEncrypt()) return null
    try {
      return safeStorage.decryptString(Buffer.from(stored, 'base64'))
    } catch {
      return null
    }
  }

  const report = (id, error) => request('POST', `/calendars/${id}/failure`, { error })

  async function refreshOne(calendar) {
    if (calendar.kind === 'file') {
      // A file that is gone or broken: the backend keeps the error.
      try { await request('POST', `/calendars/${calendar.id}/refresh`) } catch { /* shown in Settings */ }
      return
    }
    const url = address(calendar.id)
    if (!url) {
      log(`[calendars] ${calendar.id}: no address`)
      await report(calendar.id, ADDRESS_MISSING)
      return
    }
    const fetched = await fetchFeed(url, { fetch })
    if (fetched.error) {
      log(`[calendars] ${calendar.id}: ${fetched.error}`)
      await report(calendar.id, fetched.error)
      return
    }
    try {
      await request('PUT', `/calendars/${calendar.id}/feed`, { feed: fetched.feed })
    } catch (err) {
      // 422: not a calendar; the backend keeps that as the error.
      log(`[calendars] ${calendar.id}: feed refused (${err.status ?? err.message})`)
    }
  }

  // Every calendar, or the one of id. Never throws: a backend that is down is tried
  // again on the next turn.
  function refresh(id) {
    return serial(async () => {
      let calendars
      try {
        calendars = await request('GET', '/calendars')
      } catch (err) {
        log(`[calendars] refresh skipped: ${err.message}`)
        return
      }
      if (id === undefined) forgetAddresses(new Set(calendars.filter(c => c.kind === 'url').map(c => c.id)))
      for (const calendar of calendars) {
        if (id !== undefined && calendar.id !== id) continue
        try {
          await refreshOne(calendar)
        } catch (err) {
          log(`[calendars] ${calendar.id}: refresh failed (${err.message})`)
        }
      }
    })
  }

  const calendarOf = async id => (await request('GET', '/calendars')).find(c => c.id === id) ?? null

  async function addUrl(input, name) {
    const normalized = normalizeAddress(input)
    if (normalized.error) return { error: normalized.error }
    if (!canEncrypt()) return { error: NO_ENCRYPTION }
    const encrypted = safeStorage.encryptString(normalized.url).toString('base64')
    const trimmed = typeof name === 'string' && name.trim() ? name.trim() : null
    const calendar = await request('POST', '/calendars', { kind: 'url', name: trimmed })
    setAddress(calendar.id, encrypted)
    log(`[calendars] ${calendar.id} added (address)`)
    await refresh(calendar.id)
    return { calendar: (await calendarOf(calendar.id)) ?? calendar }
  }

  async function addFile(feed, name) {
    try {
      const body = { kind: 'file', feed }
      if (typeof name === 'string' && name.trim()) body.name = name.trim()
      return { calendar: await request('POST', '/calendars', body) }
    } catch (err) {
      if (err.status === 422) return { error: NOT_A_CALENDAR_FILE }
      throw err
    }
  }

  async function replaceFile(id, feed) {
    try {
      return { calendar: await request('PUT', `/calendars/${id}/feed`, { feed }) }
    } catch (err) {
      if (err.status === 422) return { error: NOT_A_CALENDAR_FILE }
      throw err
    }
  }

  async function remove(id) {
    try {
      await request('DELETE', `/calendars/${id}`)
    } catch (err) {
      if (err.status !== 404) throw err
    }
    setAddress(id, null)
    log(`[calendars] ${id} removed`)
    return {}
  }

  async function start() {
    if (!timer) timer = setInterval(() => refresh(), REFRESH_MS)
    await refresh()
  }

  function stop() {
    if (timer) clearInterval(timer)
    timer = null
  }

  return { addUrl, addFile, replaceFile, refresh, remove, start, stop }
}

module.exports = { createCalendars, fetchFeed, normalizeAddress, REFRESH_MS, MAX_FEED_BYTES, ADDRESS_MISSING }
