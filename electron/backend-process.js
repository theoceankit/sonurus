// The backend process as the app runs it, with no Electron in it (tested on its own):
// the uvicorn arguments, how a child process is stopped and what an error answer gives.

// The arguments live in backend-args.json so the Python tests start a real backend
// exactly as the app does. --timeout-graceful-shutdown: uvicorn waits for open
// connections before the app's shutdown, and an MCP client may hold a stream open
// for as long as it runs; after 5 s uvicorn drops them and shuts the app down.
const BACKEND_ARGS = require('./backend-args.json')

// On quit the backend gets this long to end after SIGTERM, then SIGKILL.
const QUIT_KILL_AFTER_MS = 10000

function uvicornArgs() {
  return [...BACKEND_ARGS.uvicorn]
}

// SIGTERM, then SIGKILL after killAfterMs; resolves once the process has ended
// (at once if it already had, or for no process).
function stopChild(child, { killAfterMs }) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
  return new Promise(resolve => {
    const killer = setTimeout(() => child.kill('SIGKILL'), killAfterMs)
    child.once('exit', () => { clearTimeout(killer); resolve() })
    child.kill()
  })
}

// An answer with an error status as an Error: .status, and .detail, the backend's
// message for the user when its body has one ({"detail": "…"}; a list of a validation
// error is not one).
function responseError(method, route, status, text) {
  let detail = null
  try {
    const body = JSON.parse(text)
    if (typeof body?.detail === 'string' && body.detail) detail = body.detail
  } catch { /* not JSON */ }
  return Object.assign(new Error(`${method} ${route}: ${status}`), { status, detail })
}

module.exports = { QUIT_KILL_AFTER_MS, responseError, stopChild, uvicornArgs }
