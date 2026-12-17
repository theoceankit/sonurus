// The window's close button keeps Sonorus running in the tray; the app quits
// from the tray menu, asking first while a recording or a transcription runs.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

const ROOT = path.resolve(__dirname, '..', '..')
const {
  closeAction, quitQuestion, trayMenu, trayRecordingState, trayState, sameTrayState, changeTraySource, trayAvailable, confirmQuit, trayHintShown, rememberTrayHint, trayIcon,
} = require(path.join(ROOT, 'electron', 'tray.js'))

const snapshot = (over = {}) => ({ recording: null, running_job_id: null, ...over })
const live = { phase: 'live', title: 'Call', started_at: 1, sources: ['mic'] }

test('close keeps the app in the tray when the setting is on and there is a tray', () => {
  assert.equal(closeAction({ closeToTray: true, trayAvailable: true }), 'destroy')
})

test('close quits without a tray or with the setting off', () => {
  assert.equal(closeAction({ closeToTray: true, trayAvailable: false }), 'quit')
  assert.equal(closeAction({ closeToTray: false, trayAvailable: true }), 'quit')
})

test('the setting is on unless it says false', () => {
  assert.equal(closeAction({ closeToTray: undefined, trayAvailable: true }), 'destroy')
})

test('nothing running: no question', () => {
  assert.equal(quitQuestion(snapshot()), null)
  assert.equal(quitQuestion(null), null)
})

test('a recording asks to stop it', () => {
  const q = quitQuestion(snapshot({ recording: live }))
  assert.equal(q.kind, 'recording')
  assert.equal(q.message, 'Recording is in progress. Stop it and quit?')
  assert.deepEqual(q.buttons, ['Stop and quit', 'Cancel'])
})

test('a recording that is starting or stopping asks too', () => {
  for (const phase of ['starting', 'stopping']) {
    assert.equal(quitQuestion(snapshot({ recording: { ...live, phase } })).kind, 'recording')
  }
})

test('a running transcription asks whether to interrupt it', () => {
  const q = quitQuestion(snapshot({ running_job_id: 'j1' }))
  assert.equal(q.kind, 'transcription')
  assert.equal(q.message, 'Transcription will be interrupted. Quit?')
  assert.deepEqual(q.buttons, ['Quit', 'Cancel'])
})

test('a recording and a transcription: the recording question says both', () => {
  const q = quitQuestion(snapshot({ recording: live, running_job_id: 'j1' }))
  assert.equal(q.kind, 'recording')
  assert.match(q.detail, /transcription/i)
})

const menuFor = (recording, calls = []) => trayMenu({
  recording,
  open: () => calls.push('open'),
  quit: () => calls.push('quit'),
  newRecording: () => calls.push('new'),
  stopRecording: () => calls.push('stop'),
})

test('the tray menu: Open, the recording item, a separator, Quit', () => {
  const calls = []
  const menu = menuFor('idle', calls)
  assert.deepEqual(menu.map(i => i.label ?? i.type), ['Open Sonorus', 'New recording', 'separator', 'Quit Sonorus'])
  menu[0].click()
  menu[3].click()
  assert.deepEqual(calls, ['open', 'quit'])
})

test('the recording item follows the state of the recording', () => {
  const items = {
    idle: ['New recording', true],
    starting: ['Starting recording…', false],
    live: ['Stop recording', true],
    stopping: ['Saving recording…', false],
    unknown: ['New recording', false],
  }
  for (const [state, [label, enabled]] of Object.entries(items)) {
    const item = menuFor(state)[1]
    assert.equal(item.label, label, state)
    assert.equal(item.enabled, enabled, state)
  }
})

test('without a known state the recording item is off', () => {
  assert.equal(trayMenu({ open() {}, quit() {} })[1].enabled, false)
})

test('New recording and Stop recording each ask for their own dialog', () => {
  const calls = []
  menuFor('idle', calls)[1].click()
  menuFor('live', calls)[1].click()
  assert.deepEqual(calls, ['new', 'stop'])
})

test('an item that is off does nothing', () => {
  const calls = []
  for (const state of ['starting', 'stopping', 'unknown']) menuFor(state, calls)[1].click()
  assert.deepEqual(calls, [])
})

test('the state of the item comes from the recording of the snapshot', () => {
  assert.equal(trayRecordingState(null), 'idle')
  assert.equal(trayRecordingState(undefined), 'idle')
  for (const phase of ['starting', 'live', 'stopping']) assert.equal(trayRecordingState({ ...live, phase }), phase)
})

test('a phase the menu does not know turns the item off instead of breaking the menu', () => {
  for (const phase of ['paused', '', 'toString']) {
    const state = trayRecordingState({ ...live, phase })
    assert.equal(state, 'unknown', phase)
    assert.equal(menuFor(state)[1].enabled, false, phase)
  }
})

test('Windows and macOS always have a tray', async () => {
  const run = async () => { throw new Error('not called') }
  assert.equal(await trayAvailable({ platform: 'win32', run }), true)
  assert.equal(await trayAvailable({ platform: 'darwin', run }), true)
})

test('Linux: a tray when StatusNotifierWatcher has an owner', async () => {
  let asked
  const run = async (cmd, args) => { asked = [cmd, ...args]; return '(true,)\n' }
  assert.equal(await trayAvailable({ platform: 'linux', run }), true)
  assert.equal(asked[0], 'gdbus')
  assert.ok(asked.includes('org.kde.StatusNotifierWatcher'))
})

test('Linux: no tray without an owner, without gdbus or on an error', async () => {
  assert.equal(await trayAvailable({ platform: 'linux', run: async () => '(false,)\n' }), false)
  const missing = Object.assign(new Error('spawn gdbus ENOENT'), { code: 'ENOENT' })
  assert.equal(await trayAvailable({ platform: 'linux', run: async () => { throw missing } }), false)
  assert.equal(await trayAvailable({ platform: 'linux', run: async () => 'garbage' }), false)
})

function quitDeps(snapshots, answer) {
  const calls = []
  let i = 0
  return {
    calls,
    deps: {
      queue: async () => { calls.push('queue'); return snapshots[Math.min(i++, snapshots.length - 1)] },
      ask: async q => { calls.push(`ask:${q.kind}`); return answer },
      stopRecording: async () => { calls.push('stop') },
      sleep: async () => {},
      timeoutMs: 1000,
      now: (() => { let t = 0; return () => (t += 10) })(),
    },
  }
}

test('quit with nothing running: no question', async () => {
  const { calls, deps } = quitDeps([snapshot()], 0)
  assert.equal(await confirmQuit(deps), true)
  assert.deepEqual(calls, ['queue'])
})

test('quit while the backend does not answer: quits', async () => {
  const { deps } = quitDeps([snapshot()], 0)
  deps.queue = async () => { throw new Error('ECONNREFUSED') }
  assert.equal(await confirmQuit(deps), true)
})

test('Cancel keeps everything as it was', async () => {
  const { calls, deps } = quitDeps([snapshot({ recording: live })], 1)
  assert.equal(await confirmQuit(deps), false)
  assert.deepEqual(calls, ['queue', 'ask:recording'])
})

test('Stop and quit stops the recording and waits until it is saved', async () => {
  const stopping = snapshot({ recording: { ...live, phase: 'stopping' } })
  const { calls, deps } = quitDeps([snapshot({ recording: live }), stopping, stopping, snapshot()], 0)
  assert.equal(await confirmQuit(deps), true)
  assert.deepEqual(calls, ['queue', 'ask:recording', 'stop', 'queue', 'queue', 'queue'])
})

test('a recording that never finishes saving does not keep the app from quitting', async () => {
  const stopping = snapshot({ recording: { ...live, phase: 'stopping' } })
  const { deps } = quitDeps([snapshot({ recording: live }), stopping], 0)
  assert.equal(await confirmQuit(deps), true)
})

test('a transcription: Quit quits, the recording is not touched', async () => {
  const { calls, deps } = quitDeps([snapshot({ running_job_id: 'j1' })], 0)
  assert.equal(await confirmQuit(deps), true)
  assert.deepEqual(calls, ['queue', 'ask:transcription'])
})

function tmp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sonorus-tray-'))
  return { state: path.join(dir, 'user-data', 'app-state.json'), done: () => fs.rmSync(dir, { recursive: true, force: true }) }
}

test('the hint of the first close is shown once, also across restarts', () => {
  const t = tmp()
  try {
    assert.equal(trayHintShown(t.state), false)
    rememberTrayHint(t.state)
    assert.equal(trayHintShown(t.state), true)
  } finally { t.done() }
})

test('the hint keeps what else the state file holds', () => {
  const t = tmp()
  try {
    fs.mkdirSync(path.dirname(t.state), { recursive: true })
    fs.writeFileSync(t.state, JSON.stringify({ other: 1 }))
    rememberTrayHint(t.state)
    assert.deepEqual(JSON.parse(fs.readFileSync(t.state, 'utf8')), { other: 1, trayHintShown: true })
  } finally { t.done() }
})

test('a damaged state file counts as not shown', () => {
  const t = tmp()
  try {
    fs.mkdirSync(path.dirname(t.state), { recursive: true })
    fs.writeFileSync(t.state, '{')
    assert.equal(trayHintShown(t.state), false)
  } finally { t.done() }
})

test('macOS takes the template image whatever the theme: the menu bar tints it', () => {
  assert.equal(trayIcon('darwin', true), 'trayTemplate.png')
  assert.equal(trayIcon('darwin', false), 'trayTemplate.png')
})

test('Windows takes the quill that shows on the taskbar of the system theme', () => {
  assert.equal(trayIcon('win32', true), 'trayOnDark.ico')
  assert.equal(trayIcon('win32', false), 'trayOnLight.ico')
})

test('Linux takes the outlined quill whatever the theme: the colour of the panel is unknown', () => {
  assert.equal(trayIcon('linux', true), 'trayLinux.png')
  assert.equal(trayIcon('linux', false), 'trayLinux.png')
})

test('every tray icon file is in electron/assets', () => {
  for (const platform of ['darwin', 'win32', 'linux']) {
    for (const dark of [true, false]) {
      assert.ok(fs.existsSync(path.join(ROOT, 'electron', 'assets', trayIcon(platform, dark))), `${platform} ${dark}`)
    }
  }
})

const main = () => fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8')

test('main.js colours the tray by the taskbar, not by a theme of nativeTheme', () => {
  assert.match(main(), /trayIcon\(process\.platform, taskbar\?\.dark\(\)/)
  assert.doesNotMatch(main(), /shouldUseDarkColorsForSystemIntegratedUI/)
})

// The start waits for the taskbar before onReady (tests/electron/startup.test.js).
test('main.js reads the taskbar before it makes the tray', () => {
  const start = main().slice(main().indexOf('createStartup({'))
  const block = start.slice(0, start.indexOf('\n})'))
  assert.match(block, /watchTaskbar: \(\) => watchTaskbar\(\)/, 'the taskbar is not read at start-up')
  const ready = block.slice(block.indexOf('onReady:'))
  assert.match(ready, /createTray\(\)/, 'the tray would start in a guessed colour')
})

test('main.js hears a change of the Windows mode alone, with the window closed too', () => {
  const watch = main().slice(main().indexOf('function watchTaskbar()'))
  const body = watch.slice(0, watch.indexOf('\n}'))
  assert.match(body, /new BaseWindow\(\{ show: false \}\)/)
  assert.match(body, /hookWindowMessage\(WM_SETTINGCHANGE/)
})

test('main.js reads the taskbar again before the theme handler leaves for a missing window', () => {
  const handler = main().slice(main().indexOf("nativeTheme.on('updated'"))
  const update = handler.indexOf('taskbar?.changed()')
  assert.ok(update > 0, 'the handler does not read the taskbar')
  assert.ok(update < handler.indexOf('if (!mainWin'), 'a window closed to the tray would keep the old icon')
})

test('main.js runs commands without a console window flashing on Windows', () => {
  assert.match(main(), /execFile\(cmd, args, \{ timeout: 2000, windowsHide: true \}/)
})

// The sources of a recording in the tray menu: each mutes or unmutes without the window.
const source = (on, available = true) => ({ on, device: null, available })
const recordingWith = (phase, mic, system) => ({ ...live, phase, job_id: 'j', live: null, mic, system })
const sourceMenu = (recording, calls = []) => {
  const state = trayState(recording)
  return trayMenu({ ...state, open() {}, quit() {}, stopRecording() {}, setSource: (kind, on) => calls.push([kind, on]) })
}
const labels = menu => menu.map(i => i.label ?? i.type)

test('while live the menu has a source item for each source, between separators', () => {
  const menu = sourceMenu(recordingWith('live', source(true), source(true)))
  assert.deepEqual(labels(menu), [
    'Open Sonorus', 'Stop recording', 'separator', 'Mute microphone', 'Mute system audio', 'separator', 'Quit Sonorus',
  ])
  assert.equal(menu[3].enabled, true)
  assert.equal(menu[4].enabled, true)
})

test('a muted source, or one the recording was not started with, offers Unmute', () => {
  const menu = sourceMenu(recordingWith('live', source(false), source(false)))
  assert.equal(menu[3].label, 'Unmute microphone')
  assert.equal(menu[4].label, 'Unmute system audio')
  assert.equal(menu[4].enabled, true)
})

test('a click asks to turn the source the other way', () => {
  const calls = []
  const muted = sourceMenu(recordingWith('live', source(true), source(false)), calls)
  muted[3].click()
  muted[4].click()
  assert.deepEqual(calls, [['mic', false], ['system', true]])
})

test('system audio this computer cannot record is a dim item that says so', () => {
  const calls = []
  const item = sourceMenu(recordingWith('live', source(true), source(false, false)), calls)[4]
  assert.equal(item.label, 'System audio not available')
  assert.equal(item.enabled, false)
  item.click?.()
  assert.deepEqual(calls, [])
})

test('while starting or stopping the source items show, dim, and do nothing', () => {
  for (const phase of ['starting', 'stopping']) {
    const calls = []
    const menu = sourceMenu(recordingWith(phase, source(true), source(false)), calls)
    assert.deepEqual(labels(menu).slice(3, 5), ['Mute microphone', 'Unmute system audio'], phase)
    assert.equal(menu[3].enabled, false, phase)
    assert.equal(menu[4].enabled, false, phase)
    menu[3].click()
    menu[4].click()
    assert.deepEqual(calls, [], phase)
  }
})

test('no source items without a recording, without the backend or for an unknown phase', () => {
  const plain = ['Open Sonorus', 'New recording', 'separator', 'Quit Sonorus']
  assert.deepEqual(labels(sourceMenu(null)), plain)
  assert.deepEqual(trayState(recordingWith('live', source(true), source(true)), { connected: false }), { recording: 'unknown', sources: null })
  assert.deepEqual(trayState(recordingWith('paused', source(true), source(true))), { recording: 'unknown', sources: null })
})

test('the menu is built again when the phase or a source changes, not for a new level or device', () => {
  const base = recordingWith('live', source(true), source(false))
  const same = (a, b) => sameTrayState(trayState(a), trayState(b))
  assert.equal(same(base, { ...base, started_at: 99, mic: { ...base.mic, device: 'hw:1' } }), true)
  assert.equal(same(base, { ...base, mic: source(false) }), false)
  assert.equal(same(base, { ...base, system: source(false, false) }), false)
  assert.equal(same(base, { ...base, phase: 'stopping' }), false)
  assert.equal(same(base, null), false)
})

const sourceChange = async (failure, on = true) => {
  const sent = []
  const notices = []
  const lines = []
  await changeTraySource('mic', on, {
    request: async (...args) => { sent.push(args); if (failure) throw failure },
    notifyError: notice => notices.push(notice),
    log: line => lines.push(line),
  })
  return { sent, notices, lines }
}

test('a source item sends PATCH /audio/recording/sources/{kind} with on', async () => {
  const { sent, notices } = await sourceChange(null, false)
  assert.deepEqual(sent, [['PATCH', '/audio/recording/sources/mic', { on: false }]])
  assert.deepEqual(notices, [])
})

test('a source that did not turn on is told by a notification with the reason, and logged', async () => {
  const failure = Object.assign(new Error('PATCH /audio/recording/sources/mic: 400'), { status: 400, detail: 'No such device' })
  const { notices, lines } = await sourceChange(failure)
  assert.deepEqual(notices, [{ title: 'Could not turn on the microphone', body: 'No such device' }])
  assert.match(lines[0], /^\[tray\] Could not turn on the microphone: No such device$/)
})

test('a failed mute and a backend that does not answer are told too', async () => {
  const refused = await sourceChange(Object.assign(new Error('x'), { status: 500, detail: null }), false)
  assert.deepEqual(refused.notices, [{ title: 'Could not change the microphone', body: 'The backend refused the change.' }])
  const gone = await sourceChange(new Error('connect ECONNREFUSED'))
  assert.deepEqual(gone.notices, [{ title: 'Could not turn on the microphone', body: 'The backend did not answer.' }])
  assert.match(gone.lines[0], /ECONNREFUSED/)
})

test('a recording that stopped meanwhile (409) is no error', async () => {
  const { notices, lines } = await sourceChange(Object.assign(new Error('x'), { status: 409, detail: 'No recording is in progress' }))
  assert.deepEqual(notices, [])
  assert.deepEqual(lines, [])
})

test('main.js sends the source of a tray click and notifies only with notifications on', () => {
  const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8')
  assert.match(main, /setSource: \(kind, on\) => void changeTraySource\(kind, on,/)
  assert.match(main, /notifyError: notice => \{ if \(notificationsOn\(savedSettings\(\)\)\) notify\(/)
  assert.match(main, /setTrayState\(trayState\(event\.recording\)\)/)
})
