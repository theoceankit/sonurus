const { app, BaseWindow, BrowserWindow, ipcMain, dialog, Menu, Notification, Tray, nativeImage, nativeTheme, net, safeStorage, session, clipboard, shell } = require('electron')
const path = require('path')
const fs = require('fs')
const { execFile } = require('child_process')
const { BackendRefusedError, backendRequest, restartBackend, startBackend, stopBackend } = require('./backend')
const { devUserDataPath } = require('./backend-identity')
const { dialogFolder, rememberDialogFolder } = require('./dialog-folder')
const { saveAudioExport, saveExport } = require('./export-file')
const { showModelsFolder } = require('./models-folder')
const { openLink, openThirdPartyComponents } = require('./links')
const { openPrivacySettings, privacySettingsUrl } = require('./privacy-settings')
const { askWindowToFinish } = require('./window-closing')
const { changeTraySource, closeAction, confirmQuit, rememberTrayHint, sameTrayState, trayAvailable, trayHintShown, trayIcon, trayMenu, trayState } = require('./tray')
const { watchTaskbarTheme, WM_SETTINGCHANGE } = require('./taskbar-theme')
const { watchBackendEvents } = require('./backend-events')
const { appUserModelId, micApps, notificationsOn, promptFor, rememberMicApp, stopOutcome, stopTimedOut } = require('./recording-prompts')
const { createNotifier, notificationRefusal, rememberNotificationRefusal } = require('./notifications')
const { createJobNotices, windowAway } = require('./job-notices')
const { uiEntry } = require('./ui-entry')
const { fromPage, guardIpc } = require('./ipc-sender')
const { windowChrome, themeSource, overlayDimmer } = require('./window-chrome')
const { configureLog, log, rotateLog } = require('./log')
const { createCalendars, MAX_FEED_BYTES } = require('./calendars')
const { createStartup } = require('./startup')

// Dev mode keeps its data apart from the packaged app (electron/backend-identity.js).
// Must run before the app is ready: settings, the backend's data dir and logs follow it.
const devUserData = devUserDataPath({
  isPackaged: app.isPackaged,
  hasUserDataSwitch: app.commandLine.hasSwitch('user-data-dir'),
  appData: app.getPath('appData'),
})
if (devUserData) app.setPath('userData', devUserData)

// One app per data dir: started again while it runs, in the tray too, the running one
// opens its window instead of a second backend fighting for the port. After the
// userData path, which the lock is taken in.
const singleInstance = app.requestSingleInstanceLock()
if (!singleInstance) app.quit()

// The app log: lines of the main process and the backend's stderr (electron/log.js).
const getLogPath = () => path.join(app.getPath('userData'), 'sonorus.log')
configureLog({ file: getLogPath() })

// Notifications on Windows need an AppUserModelID (electron/recording-prompts.js).
if (process.platform === 'win32') {
  app.setAppUserModelId(appUserModelId({ isPackaged: app.isPackaged, execPath: process.execPath }))
}

// macOS routes Cmd+C/V/X/A through the app's Edit menu — without it,
// paste doesn't work in any text field. Windows/Linux handle it at OS level.
if (process.platform === 'darwin') {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Edit', submenu: [
      { role: 'cut' }, { role: 'copy' }, { role: 'paste' },
      { role: 'selectAll' }, { type: 'separator' },
      { role: 'undo' }, { role: 'redo' },
    ]},
  ]))
} else {
  Menu.setApplicationMenu(null)
}

let mainWin = null
let titleBarDimmer = null
let tray = null
let trayFile = null
// Windows: the colour of the taskbar (electron/taskbar-theme.js), and the window that is
// never shown and only hears the system say a setting changed.
let taskbar = null
let settingsListener = null
// Whether there is a tray to stay in (electron/tray.js); found out at start-up.
let hasTray = Promise.resolve(false)
// Set once the app may quit: the question was asked, or there was nothing to ask.
let quitConfirmed = false
let quitAsked = false
// Set once the first window is made: before that, nothing opens one.
let started = false
// The backend's queue events, heard here for the notifications of a call.
let backendEvents = null
// What a click on a notification or the tray menu asks the window to open, until the window takes it.
let windowIntent = null
// A recording stopped automatically, until the backend says how it ended.
let autoStop = null
const AUTO_STOP_WAIT_MS = 60000

// What the window loads, and so the only page main answers over IPC (ipc-sender.js).
const entry = uiEntry({
  isPackaged: app.isPackaged,
  devUrl: process.env.SONORUS_UI_DEV_URL,
  electronDir: __dirname,
})
const fromUi = win => event => fromPage(event, win, entry)
const ipc = guardIpc(ipcMain, { fromPage: event => fromPage(event, mainWin, entry), log })

// The window first, the backend beside it (electron/startup.js). What needs the backend
// waits for it to answer: the page through backend-ready, and here onReady.
const startup = createStartup({
  platform: process.platform,
  createWindow: () => {
    started = true
    createWindow()
  },
  watchTaskbar: () => watchTaskbar(),
  startBackend: () => startBackend(),
  onReady: async () => {
    backendEvents = watchBackendEvents({ url: 'ws://127.0.0.1:8000/ws/queue',
      onEvent: onBackendEvent,
      onSnapshot: onQueueSnapshot,
      onDisconnect: () => setTrayState(trayState(null, { connected: false })),
    })
    if (await hasTray) createTray()
    void calendars.start()
  },
  isRefusal: err => err instanceof BackendRefusedError,
  showError: (title, text) => dialog.showErrorBox(title, text),
  quitNow: () => quitNow(),
  quitting: () => quitConfirmed,
  logPath: getLogPath(),
})

// The page reaches the backend only once this resolves: until then it shows that the
// app is starting, and never reads a backend on port 8000 that main would refuse.
ipc.handle('backend-ready', () => startup.ready)

// Before the window goes, the page saves what waits. Before the backend answered it
// has shown nothing that could wait, and has no one listening yet.
const finishWindow = win => (startup.isReady()
  ? askWindowToFinish(win, { ipc: ipcMain, fromPage: fromUi(win) })
  : Promise.resolve())

function createWindow() {
  if (entry.file && !fs.existsSync(entry.file)) {
    dialog.showErrorBox('Sonorus — UI not built', `${entry.file} does not exist.\n\nRun: npm run build:ui`)
    quitNow()
    return
  }

  mainWin = new BrowserWindow({
    width:     1200,
    height:    800,
    minWidth:  900,
    minHeight: 600,
    backgroundColor: '#FFFFFF',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    ...windowChrome(nativeTheme.shouldUseDarkColors),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  })

  // macOS draws its own window buttons, with no strip to colour.
  const win = mainWin
  if (process.platform !== 'darwin') {
    titleBarDimmer = overlayDimmer(overlay => { if (!win.isDestroyed()) win.setTitleBarOverlay(overlay) }, {
      dark: nativeTheme.shouldUseDarkColors,
    })
  }
  // A page that loads again has no modal open, whatever the last one said.
  win.webContents.on('did-start-loading', () => titleBarDimmer?.set(false))
  win.on('close', event => {
    if (quitConfirmed) return
    // Held while the tray check settles; then destroyed for the tray, or quit as asked.
    event.preventDefault()
    // The page saves what waits first: a note typed a moment ago.
    void finishWindow(win).then(() => hasTray).then(available => {
      if (closeAction({ closeToTray: savedSettings().closeToTray, trayAvailable: available }) === 'quit') {
        void requestQuit()
        return
      }
      if (!win.isDestroyed()) win.destroy()
      showTrayHint()
    })
  })
  // In front, the window has said what finished: the next notification starts anew.
  win.on('focus', () => jobNotices.reset())
  win.on('closed', () => {
    titleBarDimmer?.stop()
    titleBarDimmer = null
    if (mainWin === win) mainWin = null
  })

  if (entry.url) mainWin.loadURL(entry.url)
  else mainWin.loadFile(entry.file)

  // The page never navigates itself. Blocks e.g. a file dropped
  // outside a drop zone from replacing the app with that file.
  mainWin.webContents.on('will-navigate', e => e.preventDefault())

  // F12 opens DevTools in development only
  if (!app.isPackaged) {
    mainWin.webContents.on('before-input-event', (_e, input) => {
      if (input.type === 'keyDown' && input.key === 'F12') mainWin.webContents.openDevTools()
    })
  }
}

const getSettingsPath = () => path.join(app.getPath('userData'), 'settings.json')
const getDialogStatePath = () => path.join(app.getPath('userData'), 'dialog-state.json')
const getExportDialogStatePath = () => path.join(app.getPath('userData'), 'export-dialog-state.json')
const getAppStatePath = () => path.join(app.getPath('userData'), 'app-state.json')

const DEFAULT_SETTINGS = {
  scale: 100,
  transcribeLang: 'auto',
  transcribeModel: null,
  transcribeModelHistory: [],
  exportTranscript: true,
  exportTimestamps: true,
  exportSpeakers: true,
  exportSpeakerLabel: 'name',
  exportNotes: false,
  exportHighlights: true,
  recordingAudioSource: 'both',
  recordingMicDevice: null,
  recordingSystemDevice: null,
  recentTranscriptIds: [],
  theme: 'system',
  closeToTray: true,
  notifications: true,
  notifyTranscriptions: true,
  promptStart: true,
  promptStartApps: 'any',
  promptStartSelected: [],
  promptEnd: 'suggest',
  inspectorWidth: null,
  sidebarWidth: null,
  notesInCentre: false,
  liveTranscription: false,
  liveTranscriptionModel: 'base',
  firstDayOfWeek: 'auto',
  collapsedSections: [],
}

// The theme: 'system' follows the OS. themeSource also sets prefers-color-scheme in
// the page, which the UI follows (ui/src/platform/theme.ts).
ipc.handle('set-theme', (_e, source) => {
  nativeTheme.themeSource = themeSource(source)
})

// The OS or the setting changed the theme: the window behind the page takes it, and
// the strip of the window buttons moves to it as the page cross-fades.
nativeTheme.on('updated', () => {
  taskbar?.changed()
  if (!mainWin || mainWin.isDestroyed()) return
  mainWin.setBackgroundColor(windowChrome(nativeTheme.shouldUseDarkColors).backgroundColor)
  titleBarDimmer?.setTheme(nativeTheme.shouldUseDarkColors)
})

ipc.handle('set-zoom', (_e, factor) => {
  if (mainWin) mainWin.webContents.setZoomFactor(factor)
})

ipc.handle('read-settings', () => {
  try {
    return JSON.parse(fs.readFileSync(getSettingsPath(), 'utf8'))
  } catch {
    return DEFAULT_SETTINGS
  }
})

ipc.handle('write-settings', (_e, data) => {
  const p = getSettingsPath()
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, JSON.stringify(data, null, 2), 'utf8')
})

ipc.handle('open-files', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog({
    defaultPath: dialogFolder(getDialogStatePath()),
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: 'Audio / Video', extensions: ['wav', 'mp3', 'm4a', 'flac', 'ogg', 'mp4', 'mkv', 'webm'] },
    ],
  })
  if (canceled || !filePaths.length) return []
  rememberDialogFolder(getDialogStatePath(), filePaths[0])
  return filePaths
})

// A modal is open or closed: the window buttons dim with its scrim.
ipc.on('window-dimmed', (_e, dimmed, startedAt) => {
  titleBarDimmer?.set(Boolean(dimmed), Number(startedAt))
})

// The dialog a notification asked for, taken once by the window (on load, or when
// told an intent is waiting).
ipc.handle('take-window-intent', () => {
  const intent = windowIntent
  windowIntent = null
  return intent
})
ipc.handle('get-mic-apps', () => micApps(getAppStatePath()))
ipc.handle('get-notification-refusal', () => notificationRefusal(getAppStatePath()))

ipc.handle('get-platform', () => process.platform)
ipc.handle('get-tray-available', () => hasTray)
ipc.handle('get-app-version', () => app.getVersion())

ipc.handle('write-clipboard', async (_e, text) => { await clipboard.writeText(text) })

function exportDialogs() {
  return {
    statePath: getExportDialogStatePath(),
    showSaveDialog: options => dialog.showSaveDialog(mainWin, options),
    confirmReplace: async filePath => {
      const { response } = await dialog.showMessageBox(mainWin, {
        type: 'question',
        buttons: ['Replace', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        message: `"${path.basename(filePath)}" already exists. Replace it?`,
      })
      return response === 0
    },
  }
}

ipc.handle('save-export', (_e, request) => saveExport(request, exportDialogs()))

// The backend makes the mp3; the window hears once the dialog is closed, as encoding
// a long recording takes a while.
ipc.handle('save-audio-export', (event, request) => {
  return saveAudioExport(request, {
    ...exportDialogs(),
    backendUrl: 'http://127.0.0.1:8000',
    onWriting: () => { if (!event.sender.isDestroyed()) event.sender.send('audio-export-writing') },
  })
})

// Ctrl/⌘+click on a link in a note.
ipc.handle('open-link', (_e, address) => openLink(address, { openExternal: url => shell.openExternal(url) }))
ipc.handle('open-third-party-components', () => openThirdPartyComponents({ openExternal: url => shell.openExternal(url) }))
// Open System Settings in a toast about a capture permission: the page names the kind only.
ipc.handle('can-open-privacy-settings', (_e, kind) => privacySettingsUrl(process.platform, kind) !== null)
ipc.handle('open-privacy-settings', (_e, kind) =>
  openPrivacySettings(kind, { platform: process.platform, openExternal: url => shell.openExternal(url) }))

ipc.handle('show-models-folder', () => showModelsFolder({ openPath: p => shell.openPath(p) }))

function savedSettings() {
  try {
    return JSON.parse(fs.readFileSync(getSettingsPath(), 'utf8')) ?? {}
  } catch { return {} /* settings not yet created */ }
}

const runCommand = (cmd, args) => new Promise((resolve, reject) => {
  execFile(cmd, args, { timeout: 2000, windowsHide: true }, (err, stdout) => (err ? reject(err) : resolve(stdout)))
})

// Calendars (electron/calendars.js): main keeps the addresses and fetches them. A feed
// may be large: its PUT gets longer than other requests to the backend.
const calendars = createCalendars({
  request: (method, route, body) => backendRequest(method, route, body === undefined ? 5000 : 60000, body),
  fetch: (url, options) => net.fetch(url, options),
  safeStorage,
  statePath: getAppStatePath(),
  log,
  setInterval,
  clearInterval,
})

// The text of an .ics file the user picks, or null when the dialog is cancelled.
async function pickCalendarFile() {
  const { canceled, filePaths } = await dialog.showOpenDialog(mainWin, {
    defaultPath: dialogFolder(getDialogStatePath()),
    properties: ['openFile'],
    filters: [{ name: 'Calendar', extensions: ['ics', 'ical', 'ifb', 'icalendar'] }],
  })
  if (canceled || !filePaths.length) return null
  rememberDialogFolder(getDialogStatePath(), filePaths[0])
  const file = filePaths[0]
  if (fs.statSync(file).size > MAX_FEED_BYTES) return { error: 'The file is too large for a calendar' }
  return { feed: fs.readFileSync(file, 'utf8'), name: path.basename(file, path.extname(file)) }
}

ipc.handle('calendar-add-url', (_e, address, name) => calendars.addUrl(address, name))
ipc.handle('calendar-add-file', async () => {
  const picked = await pickCalendarFile()
  if (!picked) return { canceled: true }
  if (picked.error) return { error: picked.error }
  return calendars.addFile(picked.feed)
})
ipc.handle('calendar-replace-file', async (_e, id) => {
  const picked = await pickCalendarFile()
  if (!picked) return { canceled: true }
  if (picked.error) return { error: picked.error }
  return calendars.replaceFile(String(id), picked.feed)
})
ipc.handle('calendar-refresh', (_e, id) => calendars.refresh(typeof id === 'string' ? id : undefined))
ipc.handle('calendar-remove', (_e, id) => calendars.remove(String(id)))

// GPU acceleration applied or removed: the renderer asks once the backend
// said it may restart (POST /gpu/restart → ready).
ipc.handle('restart-backend', async () => {
  await restartBackend()
})

app.whenReady().then(async () => {
  if (!singleInstance) return
  hasTray = trayAvailable({ platform: process.platform, run: runCommand })
  // The saved theme before the window exists, so it opens in its colours.
  nativeTheme.themeSource = themeSource(savedSettings().theme)

  // No spell checking: transcripts are in any language, and on Windows and
  // Linux Chromium downloads its dictionaries from Google at start-up. An
  // empty language list is what stops the download; macOS uses the system
  // spell checker (no download, setSpellCheckerLanguages is a no-op there).
  session.defaultSession.setSpellCheckerEnabled(false)
  session.defaultSession.setSpellCheckerLanguages([])
  // The backend records the microphone and system audio; the page needs no device.
  // Without a handler Electron would grant every request, so all are refused.
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false)
  })

  // A new log once it grew too big; only here, so a second instance leaves it alone.
  rotateLog(getLogPath())

  await startup.run()
})

// A transcription finished or failed (electron/job-notices.js); a call may have started
// or ended: a notification, an automatic stop or nothing,
// as the settings say (electron/recording-prompts.js).
function onBackendEvent(event) {
  onAutoStopOutcome(event)
  jobNotices.onEvent(event, openWithIntent)
  if (event.type === 'mic_app_active') rememberMicApp(getAppStatePath(), event)
  const recording = backendEvents?.recording() ?? null
  const prompt = promptFor(event, { settings: savedSettings(), recording })
  if (!prompt) return
  if (prompt.kind === 'stop') {
    stopAutomatically(recording.title)
    return
  }
  notify(prompt, () => openWithIntent(prompt.intent))
}

function onQueueSnapshot(event) {
  onAutoStopOutcome(event)
  setTrayState(trayState(event.recording))
}

// Stop answers before the recording is saved: the notice waits for how it ended.
function stopAutomatically(title) {
  if (autoStop) return
  autoStop = { title, timer: setTimeout(() => endAutoStop(stopTimedOut(title)), AUTO_STOP_WAIT_MS) }
  backendRequest('POST', '/audio/recording/stop').catch(() => {
    // Already stopped, or the backend is gone: nothing was stopped here.
    clearTimeout(autoStop?.timer)
    autoStop = null
  })
}

function onAutoStopOutcome(event) {
  if (!autoStop) return
  const notice = stopOutcome(event, autoStop.title)
  if (notice) endAutoStop(notice)
}

function endAutoStop(notice) {
  clearTimeout(autoStop?.timer)
  autoStop = null
  notify(notice, () => showWindow())
}

// A refusal of the system is logged and kept for Settings → Notifications until a
// notification shows again (electron/notifications.js).
const notifier = createNotifier({
  Notification,
  log,
  onRefused: refusal => setNotificationRefusal(refusal),
  onShown: () => { if (notificationRefusal(getAppStatePath())) setNotificationRefusal(null) },
})

function notify(notice, onClick) {
  return notifier.notify(notice, { onClick })
}

// A transcription that finished or failed while the window is not in front
// (electron/job-notices.js).
const jobNotices = createJobNotices({
  notify,
  settings: () => savedSettings(),
  windowAway: () => windowAway(mainWin),
})

function setNotificationRefusal(refusal) {
  rememberNotificationRefusal(getAppStatePath(), refusal)
  if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('notification-refusal')
}

// The window in front, told to open a dialog.
function openWithIntent(intent) {
  windowIntent = intent
  showWindow()
  // A window still loading takes the intent when its page starts.
  if (mainWin && !mainWin.isDestroyed() && !mainWin.webContents.isLoading()) mainWin.webContents.send('window-intent')
}

// The window, made again if it was closed to the tray, in front.
function showWindow() {
  if (!started || quitConfirmed) return
  if (!mainWin || mainWin.isDestroyed()) {
    createWindow()
    return
  }
  if (mainWin.isMinimized()) mainWin.restore()
  mainWin.show()
  mainWin.focus()
}

const currentTrayFile = () => trayIcon(process.platform, taskbar?.dark() ?? true)
const trayImage = file => nativeImage.createFromPath(path.join(__dirname, 'assets', file))

function watchTaskbar() {
  taskbar = watchTaskbarTheme({ run: runCommand, onChange: updateTrayIcon })
  // Not the main window: that one is gone while Sonorus is in the tray.
  settingsListener = new BaseWindow({ show: false })
  settingsListener.hookWindowMessage(WM_SETTINGCHANGE, () => taskbar.changed())
  return taskbar.refresh()
}

// The Windows mode changed: the quill takes the colour of the new taskbar.
function updateTrayIcon() {
  if (!tray) return
  const file = currentTrayFile()
  if (file === trayFile) return
  trayFile = file
  tray.setImage(trayImage(file))
}

// The quill in the tray, in the file for this system and theme (electron/tray.js).
function createTray() {
  trayFile = currentTrayFile()
  tray = new Tray(trayImage(trayFile))
  tray.setToolTip('Sonorus')
  buildTrayMenu()
  // Where the tray sends clicks (Windows, KDE); on GNOME a click opens the menu.
  tray.on('click', showWindow)
}

// The state of the recording item and the sources (electron/tray.js). Kept here, as
// the first snapshot may come before the tray exists.
let trayShown = trayState(null, { connected: false })

// Only on a change: a menu set again while it is open may close on some systems.
function setTrayState(state) {
  if (sameTrayState(state, trayShown)) return
  trayShown = state
  if (tray) buildTrayMenu()
}

function buildTrayMenu() {
  tray.setContextMenu(Menu.buildFromTemplate(trayMenu({
    ...trayShown,
    open: showWindow,
    quit: () => void requestQuit(),
    newRecording: () => openWithIntent({ dialog: 'new-recording', app: null }),
    stopRecording: () => openWithIntent({ dialog: 'stop-recording' }),
    setSource: (kind, on) => void changeTraySource(kind, on, {
      // As long as a start from the window may wait: the system may ask for the microphone.
      request: (method, route, body) => backendRequest(method, route, 60000, body),
      notifyError: notice => { if (notificationsOn(savedSettings())) notify(notice, () => showWindow()) },
      log,
    }),
  })))
}

// The first time the window closes to the tray, the system says where the app went. It
// counts as said once the system showed it: after a refusal it comes again on the next close.
function showTrayHint() {
  if (!notificationsOn(savedSettings()) || trayHintShown(getAppStatePath())) return
  notifier.notify(
    { title: 'Sonorus', body: 'Sonorus is still running. Quit it from the tray icon.' },
    { onShow: () => rememberTrayHint(getAppStatePath()) },
  )
}

function quitNow() {
  quitConfirmed = true
  app.quit()
}

// Every way to quit comes here: the tray menu, Cmd+Q, the close button without a tray
// or with the setting off. A recording or a transcription is asked about first.
async function requestQuit() {
  if (quitConfirmed || quitAsked) return
  quitAsked = true
  try {
    const go = await confirmQuit({
      queue: () => backendRequest('GET', '/queue'),
      stopRecording: () => backendRequest('POST', '/audio/recording/stop'),
      ask: async question => {
        const options = {
          type: 'question',
          message: question.message,
          detail: question.detail,
          buttons: question.buttons,
          defaultId: 0,
          cancelId: 1,
          noLink: true,
        }
        const parent = mainWin && !mainWin.isDestroyed() ? mainWin : null
        const { response } = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options)
        return response
      },
      sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
    })
    if (!go) return
    await finishWindow(mainWin)
    quitNow()
  } finally {
    quitAsked = false
  }
}

app.on('second-instance', () => showWindow())
// macOS: a click on the Dock icon.
app.on('activate', () => showWindow())
app.on('before-quit', event => {
  if (quitConfirmed) return
  event.preventDefault()
  void requestQuit()
})
// The window is gone by now; the app stays until its backend has ended (SIGKILL after
// 10 s), so no backend outlives it. The second pass finds it stopped and quits. It
// starts on a later turn: a quit asked for while will-quit is still being handled
// (no backend of ours to wait for) is ignored, and the app would never end.
let backendStopped = false
app.on('will-quit', event => {
  backendEvents?.close()
  calendars.stop()
  if (backendStopped) return
  event.preventDefault()
  backendStopped = true
  stopBackend()
    .catch(err => log(`[backend] stop on quit failed: ${err.message}`))
    .finally(() => setImmediate(() => app.quit()))
})
// Closing the window does not quit by itself: its close handler decides.
app.on('window-all-closed', () => {})
