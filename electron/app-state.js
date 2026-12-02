// app-state.json in userData: what the main process remembers between runs — the
// notice of the first close to the tray (electron/tray.js), the apps that held a
// microphone (electron/recording-prompts.js) and the last refused notification
// (electron/notifications.js). A file of its own, as settings.json is rewritten
// whole by the renderer.

const fs = require('fs')
const path = require('path')

// The saved state, {} when there is none yet or it is damaged.
function readAppState(statePath) {
  try {
    const state = JSON.parse(fs.readFileSync(statePath, 'utf8'))
    return state && typeof state === 'object' ? state : {}
  } catch { return {} }
}

// change(state) → the state to save. A write that fails is left to the caller's next try.
function updateAppState(statePath, change) {
  try {
    fs.mkdirSync(path.dirname(statePath), { recursive: true })
    fs.writeFileSync(statePath, JSON.stringify(change(readAppState(statePath))), 'utf8')
  } catch { /* remembered next time */ }
}

module.exports = { readAppState, updateAppState }
