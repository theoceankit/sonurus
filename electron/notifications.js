// Notifications of the main process. The system may refuse one: macOS for an app it
// does not allow to notify, Windows with notifications turned off for the app. Electron
// says so with 'failed' (macOS and Windows), or Notification.isSupported() is false; a
// refusal goes to the log and is kept for Settings → Notifications until a notification
// shows again.

const { readAppState, updateAppState } = require('./app-state')

const UNSUPPORTED = 'notifications are not supported on this system'

// Notification: Electron's class. log(line): the main process log. onRefused({ title,
// error }) and onShown() hear about every notification.
function createNotifier({ Notification, log, onRefused, onShown }) {
  // On screen: kept from the garbage collector, which would drop their click.
  const kept = new Set()

  const refused = (title, error) => {
    log(`[notifications] "${title}" not shown: ${error}`)
    onRefused?.({ title, error })
  }

  // onClick: a click on it; onShow: the system showed it. Returns { close }, which takes
  // it off the screen (a summary replacing it).
  function notify({ title, body }, { onClick, onShow } = {}) {
    if (!Notification.isSupported()) {
      refused(title, UNSUPPORTED)
      return { close() {} }
    }
    const notification = new Notification({ title, body })
    kept.add(notification)
    const forget = () => kept.delete(notification)
    notification.on('show', () => {
      onShown?.()
      onShow?.()
    })
    notification.on('click', () => { forget(); onClick?.() })
    notification.on('close', forget)
    notification.on('failed', (_event, error) => {
      forget()
      refused(title, String(error))
    })
    notification.show()
    return {
      close() {
        forget()
        notification.close()
      },
    }
  }

  return { notify, onScreen: () => kept.size }
}

// The last refusal, { title, error }, or null.
function notificationRefusal(statePath) {
  const refusal = readAppState(statePath).notificationRefusal
  if (!refusal || typeof refusal !== 'object' || typeof refusal.error !== 'string') return null
  return { title: String(refusal.title ?? ''), error: refusal.error }
}

// Kept in app-state.json (electron/app-state.js); null clears it. A failed write
// loses nothing: the log still has it.
function rememberNotificationRefusal(statePath, refusal) {
  updateAppState(statePath, ({ notificationRefusal: _old, ...rest }) => (
    refusal ? { ...rest, notificationRefusal: { title: refusal.title, error: refusal.error } } : rest
  ))
}

module.exports = { createNotifier, notificationRefusal, rememberNotificationRefusal }
