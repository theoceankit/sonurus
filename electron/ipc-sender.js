// Who may ask the main process: only the window's own page. Every IPC handler of
// main goes through guardIpc(), so none answers another window, a frame inside the
// page, or the window once it shows anything but the UI (uiEntry() in ui-entry.js).
const { pathToFileURL } = require('url')

const LOGGED_ADDRESS = 200

// The address belongs to the UI the window loads: the built index.html (any hash or
// query), or anything of the dev server's origin in development.
function isUiAddress(address, entry, toFileUrl = pathToFileURL) {
  let url
  try {
    url = new URL(address)
  } catch {
    return false
  }
  if (entry.url) return url.origin === new URL(entry.url).origin
  const built = toFileUrl(entry.file)
  return url.protocol === 'file:' && url.host === built.host &&
    withCapitalDrive(url.pathname) === withCapitalDrive(built.pathname)
}

// Chromium shows a Windows drive letter in capitals (file:///C:/…), while __dirname
// keeps the case the app was started with.
function withCapitalDrive(pathname) {
  return pathname.replace(/^\/([a-z]):/, (_m, drive) => `/${drive.toUpperCase()}:`)
}

// The message came from the main frame of the window, which shows the UI.
function fromPage(event, win, entry) {
  if (!win || win.isDestroyed()) return false
  if (event.sender !== win.webContents) return false
  const frame = event.senderFrame
  if (!frame || frame.parent) return false
  return isUiAddress(frame.url, entry)
}

// ipcMain.handle and ipcMain.on that pass on only what fromPage() lets through. A
// refused invoke rejects in the sender; a refused message is dropped. Both leave a
// line in the log.
function guardIpc(ipc, { fromPage, log }) {
  const refused = (channel, event) => {
    // An address can be a whole page (data:); the start of it says enough.
    const address = event.senderFrame?.url || 'no frame'
    const shown = address.length > LOGGED_ADDRESS ? `${address.slice(0, LOGGED_ADDRESS)}…` : address
    log(`IPC ${channel} refused: not the app's page (${shown})`)
  }
  return {
    handle(channel, handler) {
      ipc.handle(channel, (event, ...args) => {
        if (!fromPage(event)) {
          refused(channel, event)
          throw new Error(`IPC ${channel} refused: not the app's page`)
        }
        return handler(event, ...args)
      })
    },
    on(channel, listener) {
      ipc.on(channel, (event, ...args) => {
        if (!fromPage(event)) {
          refused(channel, event)
          return
        }
        listener(event, ...args)
      })
    },
  }
}

module.exports = { fromPage, guardIpc, isUiAddress }
