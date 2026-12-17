const { app } = require('electron')
const { spawn } = require('child_process')
const path = require('path')
const http = require('http')
const fs   = require('fs')
const { gpuBackendEnv, gpuSupported, markPackError, prepareGpuStart, runProbe } = require('./gpu-pack')
const { reuseDecision, servesDataDir } = require('./backend-identity')
const { databaseRefusal } = require('./database-refusal')
const { backendOutput, log } = require('./log')
const { QUIT_KILL_AFTER_MS, responseError, stopChild, uvicornArgs } = require('./backend-process')

let proc = null

// ── paths ─────────────────────────────────────────────────────────────────────

function getPythonExe() {
  const isWin = process.platform === 'win32'
  // Packaged: python-build-standalone with every library installed into it
  // at build time (scripts/bundle-backend.js). Dev: the project's .venv.
  if (app.isPackaged) {
    const pyDist = path.join(process.resourcesPath, 'backend', 'python-dist')
    return isWin ? path.join(pyDist, 'python.exe') : path.join(pyDist, 'bin', 'python3')
  }
  return isWin
    ? path.join(__dirname, '..', '.venv', 'Scripts', 'python.exe')
    : path.join(__dirname, '..', '.venv', 'bin', 'python3')
}

function getWorkDir() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'backend')
    : path.join(__dirname, '..')
}

// ── health check ──────────────────────────────────────────────────────────────

// → the GET /health body, {} if something answered that is not a Sonorus
// backend, null if nothing answers on the port.
function checkHealth() {
  return new Promise(resolve => {
    http.get('http://127.0.0.1:8000/health', res => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', d => { body += d })
      res.on('end', () => {
        try {
          const health = JSON.parse(body)
          resolve(res.statusCode === 200 && health && typeof health === 'object' ? health : {})
        } catch { resolve({}) }
      })
      res.on('error', () => resolve({}))
    }).on('error', () => resolve(null))
  })
}

// A request of the main process to the backend → the JSON body; body, if given, is
// sent as JSON. Rejects when nothing answers, on an error status (the error carries
// it as .status, the backend's message as .detail) or after timeoutMs.
function backendRequest(method, route, timeoutMs = 5000, body = undefined) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8')
    const headers = payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}
    const req = http.request(`http://127.0.0.1:8000${route}`, { method, timeout: timeoutMs, headers }, res => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', d => { text += d })
      res.on('end', () => {
        if (res.statusCode >= 400) {
          return reject(responseError(method, route, res.statusCode, text))
        }
        try { resolve(text ? JSON.parse(text) : null) } catch (err) { reject(err) }
      })
      res.on('error', reject)
    })
    req.on('timeout', () => req.destroy(new Error(`${method} ${route}: timed out`)))
    req.on('error', reject)
    req.end(payload ?? undefined)
  })
}

// Who this app is, to tell its own backend from another one on the port.
function identity() {
  const userData = app.getPath('userData')
  let dataDir = userData
  // The backend reports the dir with symlinks resolved (/var → /private/var on macOS).
  try { dataDir = fs.realpathSync(userData) } catch { /* not created yet */ }
  return { packaged: app.isPackaged, dataDir, platform: process.platform }
}

// Not a start-up failure of the backend: another one holds port 8000, or the
// backend refused the database (electron/database-refusal.js).
class BackendRefusedError extends Error {}

const sleep = ms => new Promise(r => setTimeout(r, ms))

// How often /health is asked while the backend starts: the window waits at most
// this long after the backend is up. A refused connection costs next to nothing.
const READY_POLL_MS = 50

// stderr: { text, ended } of the child, filled by spawnBackend.
async function waitForReady(child, stderr, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const { dataDir, platform } = identity()
    if (child.exitCode !== null || child.signalCode !== null) {
      // Its last lines may still be on their way.
      await Promise.race([stderr.ended, sleep(2000)])
      const refusal = databaseRefusal(stderr.text, dataDir)
      if (refusal) throw new BackendRefusedError(refusal)
      throw new Error(`Backend exited during start-up (${child.exitCode ?? child.signalCode})`)
    }
    // Only our own backend counts: another one may have taken the port meanwhile.
    if (servesDataDir(await checkHealth(), dataDir, platform)) return
    await sleep(READY_POLL_MS)
  }
  throw new Error('Backend did not respond within 60 seconds')
}

// ── GPU acceleration (electron/gpu-pack.js) ───────────────────────────────────

// → { gpuDir, manifestPath, usePack }, or null where the app offers no GPU download.
async function prepareGpu() {
  const manifestPath = app.isPackaged ? path.join(process.resourcesPath, 'backend', 'gpu-manifest.json') : ''
  if (!gpuSupported({ isPackaged: app.isPackaged, platform: process.platform, manifestPath })) return null
  const gpuDir = path.join(app.getPath('userData'), 'gpu')
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    const probe = packDir => runProbe(getPythonExe(), ['-m', 'app.gpu_probe'], {
      cwd: getWorkDir(),
      env: { ...process.env, PYTHONPATH: packDir, PYTHONUNBUFFERED: '1' },
    })
    const { usePack, applied, probe: result } = await prepareGpuStart({
      gpuDir, manifest, appVersion: app.getVersion(), probe,
    })
    if (applied) log(`[backend] GPU pack ${applied}`)
    if (result) log(`[backend] GPU check: ${result.ok ? `ok (${result.device})` : result.error}`)
    return { gpuDir, manifestPath, usePack }
  } catch (err) {
    log(`[backend] GPU pack not used: ${err.message}`)
    return { gpuDir, manifestPath, usePack: false }
  }
}

// ── public API ────────────────────────────────────────────────────────────────

async function startBackend() {
  // Before anything else (the GPU pack included): a backend that already
  // answers is reused only if it is ours (electron/backend-identity.js).
  const decision = reuseDecision(await checkHealth(), identity())
  if (decision.action === 'reuse') return
  if (decision.action === 'refuse') throw new BackendRefusedError(decision.message)

  const startedAt = Date.now()
  const userData = app.getPath('userData')
  const env = {
    ...process.env,
    SONORUS_DATA_DIR: userData,
    PYTHONUNBUFFERED: '1',
    VERBOSE: 'false',
    SONORUS_VERSION: app.getVersion(),
    // The backend ends itself when its stdin, a pipe this process holds and never
    // writes to, reaches EOF: the app is gone, even after a crash (app/lifeline.py).
    SONORUS_LIFELINE: 'stdin',
  }
  // The backend's log lines reach sonorus.log through its stderr (spawnBackend):
  // the main process is the log's only writer (electron/log.js).
  delete env.LOG_FILE
  // GET /health tells whether the packaged app started this backend.
  if (app.isPackaged) env.SONORUS_PACKAGED = '1'
  else delete env.SONORUS_PACKAGED

  if (app.isPackaged) {
    // Prepend bundled ffmpeg to PATH so whisperx can find it
    const binDir = path.join(process.resourcesPath, 'backend', 'bin')
    env.PATH = `${binDir}${path.delimiter}${env.PATH || process.env.PATH || ''}`
  }

  // System audio capture helper: sonorus-capture (Core Audio tap, macOS 14.2+;
  // it records under the System Audio Recording permission of the app that
  // started the backend) on macOS, sonorus-capture.exe (WASAPI loopback) on
  // Windows; Linux uses parec.
  const helper = { darwin: ['mac', 'sonorus-capture'], win32: ['win', 'sonorus-capture.exe'] }[process.platform]
  if (helper) {
    const captureBin = app.isPackaged
      ? path.join(process.resourcesPath, ...helper)
      : path.join(__dirname, 'resources', ...helper)
    if (fs.existsSync(captureBin)) {
      env.SONORUS_CAPTURE_BIN = captureBin
    }
  }

  const gpu = await prepareGpu()
  if (gpu) {
    delete env.PYTHONPATH
    Object.assign(env, gpuBackendEnv(gpu))
  }

  try {
    await spawnBackend(env)
  } catch (err) {
    // A refused database is refused with or without the pack.
    if (err instanceof BackendRefusedError || !gpu?.usePack) throw err
    // The pack broke the start (e.g. a library the check did not load): run
    // on the CPU from now on; Settings shows why.
    log(`[backend] did not start with GPU acceleration: ${err.message}`)
    await stopBackendAndWait()
    markPackError(gpu.gpuDir, `The backend did not start with GPU acceleration: ${err.message}`)
    delete env.PYTHONPATH
    await spawnBackend(env)
  }
  log(`[backend] ready in ${Date.now() - startedAt} ms`)
}

async function spawnBackend(env) {
  const child = spawn(getPythonExe(), uvicornArgs(), { cwd: getWorkDir(), env, stdio: ['pipe', 'pipe', 'pipe'] })
  proc = child

  // stderr carries the backend's log, tracebacks and the pipeline's output: to the
  // console and the app log. stdout is uvicorn's line per request: the console only.
  const out = backendOutput()
  // The start-up output, kept for a refusal (waitForReady); its tail is enough.
  const stderr = { text: '', ended: new Promise(resolve => child.stderr.once('end', resolve)) }
  child.stdout.on('data', d => process.stdout.write(`[backend] ${d}`))
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', d => { process.stderr.write(`[backend] ${d}`); out.write(d) })
  child.stderr.on('data', d => { if (stderr.text !== null) stderr.text = (stderr.text + d).slice(-65536) })
  child.stderr.on('end', () => out.end())
  child.on('exit', () => { if (proc === child) proc = null })

  await waitForReady(child, stderr)
  stderr.text = null
}

// On quit: stop the backend this app started and wait until it has ended. A
// backend that was reused, not started here (e.g. a development backend), stays.
async function stopBackend() {
  const child = proc
  proc = null
  await stopChild(child, { killAfterMs: QUIT_KILL_AFTER_MS })
}

// Stop our backend and wait until it is gone and port 8000 is free. Ours is
// the one we started, or one serving our data dir that outlived the app
// (e.g. after a crash) and was reused: that one is stopped by its pid.
async function stopBackendAndWait(timeoutMs = 15000) {
  const child = proc
  if (child && child.exitCode === null && child.signalCode === null) {
    await stopChild(child, { killAfterMs: timeoutMs })
  } else {
    const health = await checkHealth()
    const { dataDir, platform } = identity()
    if (servesDataDir(health, dataDir, platform) && Number.isInteger(health.pid)) {
      try { process.kill(health.pid) } catch { /* already gone */ }
    }
  }
  proc = null
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline && await checkHealth() !== null) await sleep(300)
}

// Apply a GPU download or removal: the backend asked for it (POST /gpu/restart).
async function restartBackend() {
  await stopBackendAndWait()
  // Never reconnect to the backend that was to be restarted: the change
  // would silently not apply.
  if (await checkHealth() !== null) {
    throw new Error('the running backend could not be stopped. Quit Sonorus and start it again to apply the change.')
  }
  await startBackend()
}

module.exports = { BackendRefusedError, backendRequest, restartBackend, startBackend, stopBackend }
