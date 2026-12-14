// The start of the app, once Electron is ready. The window comes first, so something is
// on the screen at once; the page shows "Starting…" until `ready` resolves, and only
// then reaches the backend (backend-ready IPC, docs/ui/electron/overview.md). What
// needs the backend itself, such as its queue events, the tray menu and the calendars,
// starts in onReady. A backend that fails to start ends the app with a dialog, as
// before the window came first.

function createStartup({ platform, createWindow, watchTaskbar, startBackend, onReady, isRefusal, showError, quitNow, quitting, logPath }) {
  let resolveReady
  // Never rejects: a backend that does not start quits the app, and the page just waits.
  const ready = new Promise(resolve => { resolveReady = resolve })
  let isReady = false

  async function run() {
    createWindow()
    // Beside the backend, as it does not need it: on Windows the colour of the taskbar,
    // known before the tray is made.
    const backend = startBackend().then(() => null, err => err)
    if (platform === 'win32') await watchTaskbar()
    const err = await backend
    if (err) {
      // Quitting stops the backend, which then fails to start: nothing to report.
      if (quitting()) return
      showError('Sonorus — backend error', isRefusal(err)
        ? err.message
        : `Failed to start the backend:\n${err.message}\n\nCheck ${logPath} for details.`)
      quitNow()
      return
    }
    isReady = true
    resolveReady()
    await onReady()
  }

  return { run, ready, isReady: () => isReady }
}

module.exports = { createStartup }
