// Closing the window keeps Sonorus running in the tray, with its backend: a recording
// or a transcription goes on, and later the app can tell the user something without a
// window. The app quits from the tray menu (or Cmd+Q on macOS), asking first while a
// recording or a transcription runs. Without a tray, closing the window quits as before.

const { readAppState, updateAppState } = require('./app-state')

// What the window's close button does: 'destroy' the window and stay in the tray, or
// 'quit'. closeToTray is the setting of settings.json, on unless it says false.
function closeAction({ closeToTray, trayAvailable }) {
  return trayAvailable && closeToTray !== false ? 'destroy' : 'quit'
}

// What to ask before quitting, from the queue snapshot (GET /queue); null to quit at once.
function quitQuestion(snapshot) {
  if (snapshot?.recording) {
    return {
      kind: 'recording',
      message: 'Recording is in progress. Stop it and quit?',
      detail: snapshot.running_job_id
        ? 'The recording is saved and queued. The transcription that runs now is interrupted and stays in the queue.'
        : 'The recording is saved and queued.',
      buttons: ['Stop and quit', 'Cancel'],
    }
  }
  if (snapshot?.running_job_id) {
    return {
      kind: 'transcription',
      message: 'Transcription will be interrupted. Quit?',
      detail: 'It stays in the queue.',
      buttons: ['Quit', 'Cancel'],
    }
  }
  return null
}

// The recording item of the menu, by the phase of the recording; 'unknown' while the
// backend does not answer. Both commands open a dialog in the window: a recording starts
// and stops only from there.
const RECORDING_ITEMS = {
  unknown: { label: 'New recording', enabled: false },
  idle: { label: 'New recording', enabled: true, command: 'newRecording' },
  starting: { label: 'Starting recording…', enabled: false },
  live: { label: 'Stop recording', enabled: true, command: 'stopRecording' },
  stopping: { label: 'Saving recording…', enabled: false },
}

// The state of that item from the recording of a queue snapshot.
function trayRecordingState(recording) {
  if (!recording) return 'idle'
  // A phase added to the backend and not here: nothing to offer, and the menu still builds.
  return Object.hasOwn(RECORDING_ITEMS, recording.phase) ? recording.phase : 'unknown'
}

const SOURCE_PHASES = new Set(['starting', 'live', 'stopping'])

// What the menu shows of a queue snapshot's recording: the recording item and, while
// there is a recording the menu knows, its sources. Not connected to the backend (lost,
// or before the first snapshot): the item off, no sources. The menu is built again
// only when this changes (sameTrayState).
function trayState(recording, { connected = true } = {}) {
  if (!connected) return { recording: 'unknown', sources: null }
  const state = trayRecordingState(recording)
  if (!recording || !SOURCE_PHASES.has(state)) return { recording: state, sources: null }
  const source = kind => ({ on: recording[kind]?.on === true, available: recording[kind]?.available !== false })
  return { recording: state, sources: { mic: source('mic'), system: source('system') } }
}

const sameTrayState = (a, b) => JSON.stringify(a) === JSON.stringify(b)

const SOURCE_NAMES = { mic: 'microphone', system: 'system audio' }

// A source of the recording mutes or unmutes as its button in the title bar does, one
// the recording was not started with too; only while live, as the backend changes a
// source only then. One this computer cannot record says so, dim.
function sourceItem(kind, { on, available }, live, setSource) {
  const name = SOURCE_NAMES[kind]
  if (!available) return { label: `${name[0].toUpperCase()}${name.slice(1)} not available`, enabled: false }
  return {
    label: `${on ? 'Mute' : 'Unmute'} ${name}`,
    enabled: live,
    click: () => { if (live) setSource(kind, !on) },
  }
}

function trayMenu({ open, quit, recording = 'unknown', sources = null, setSource = () => {}, ...commands }) {
  const { label, enabled, command } = RECORDING_ITEMS[recording]
  const live = recording === 'live'
  return [
    { label: 'Open Sonorus', click: () => open() },
    { label, enabled, click: () => { if (command) commands[command]() } },
    ...(sources ? [
      { type: 'separator' },
      sourceItem('mic', sources.mic, live, setSource),
      sourceItem('system', sources.system, live, setSource),
    ] : []),
    { type: 'separator' },
    { label: 'Quit Sonorus', click: () => quit() },
  ]
}

// A click on a source's item: PATCH /audio/recording/sources/{kind} from the main
// process, with or without a window. The snapshot that follows changes the menu. A
// recording that stopped meanwhile (409) is no error: the next snapshot drops the
// items. Any other failure is logged, and told by notifyError({title, body}), as no
// window heard of the request to show a toast.
async function changeTraySource(kind, on, { request, notifyError, log }) {
  try {
    await request('PATCH', `/audio/recording/sources/${kind}`, { on })
  } catch (err) {
    if (err?.status === 409) return
    const title = `Could not ${on ? 'turn on' : 'change'} the ${SOURCE_NAMES[kind]}`
    const body = err?.detail || (err?.status ? 'The backend refused the change.' : 'The backend did not answer.')
    log(`[tray] ${title}: ${err?.detail || err?.message || err}`)
    notifyError({ title, body })
  }
}

// The file of the tray icon in electron/assets, the same quill everywhere. macOS: a
// template image (black, shape in alpha), the name ending in Template tells Electron so;
// the menu bar tints it and takes the @2x file on Retina. Windows: white or black for the
// taskbar (systemDark, electron/taskbar-theme.js), which neither the mode of the apps nor
// the theme of Sonorus changes, with a frame for each display scale. Linux: nothing tells
// the colour of the panel, so a white quill in a dark outline that shows on any, one file.
function trayIcon(platform, systemDark) {
  if (platform === 'darwin') return 'trayTemplate.png'
  if (platform === 'win32') return systemDark ? 'trayOnDark.ico' : 'trayOnLight.ico'
  return 'trayLinux.png'
}

// Windows and macOS always have one. On Linux the tray is the StatusNotifierItem host
// (KDE, GNOME with the AppIndicator extension, most others): Electron shows its icon
// there and says nothing when there is none, so the bus is asked whether the host is
// there. When that cannot be told (no gdbus), there is no tray: closing the window then
// quits, rather than leaving the app running with no way back to it.
async function trayAvailable({ platform, run }) {
  if (platform !== 'linux') return true
  try {
    const out = await run('gdbus', [
      'call', '--session',
      '--dest', 'org.freedesktop.DBus',
      '--object-path', '/org/freedesktop/DBus',
      '--method', 'org.freedesktop.DBus.NameHasOwner', 'org.kde.StatusNotifierWatcher',
    ])
    return /^\(true,\)/.test(String(out).trim())
  } catch {
    return false
  }
}

const STOP_TIMEOUT_MS = 30000
const POLL_MS = 200

// Whether to go on quitting. queue() → the GET /queue snapshot, ask(question) → the
// index of the button pressed, stopRecording() → POST /audio/recording/stop. The stop
// answers at once; the recording is saved and queued after, until the snapshot has no
// recording. A backend that does not answer has nothing to lose: quit.
async function confirmQuit({ queue, ask, stopRecording, sleep, now = Date.now, timeoutMs = STOP_TIMEOUT_MS }) {
  let snapshot
  try { snapshot = await queue() } catch { return true }
  const question = quitQuestion(snapshot)
  if (!question) return true
  if (await ask(question) !== 0) return false
  if (question.kind !== 'recording') return true
  try { await stopRecording() } catch { /* stopped meanwhile: the wait below sees it */ }
  const end = now() + timeoutMs
  while (now() < end) {
    try {
      if (!(await queue())?.recording) break
    } catch { break }
    await sleep(POLL_MS)
  }
  return true
}

// The notice of the first close, kept in app-state.json (electron/app-state.js).
const trayHintShown = statePath => readAppState(statePath).trayHintShown === true

const rememberTrayHint = statePath => updateAppState(statePath, state => ({ ...state, trayHintShown: true }))

module.exports = { closeAction, quitQuestion, trayMenu, trayRecordingState, trayState, sameTrayState, changeTraySource, trayIcon, trayAvailable, confirmQuit, trayHintShown, rememberTrayHint }
