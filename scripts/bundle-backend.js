#!/usr/bin/env node
'use strict'

// Assembles backend-dist/ so electron-builder can include it as extraResources:
// python-build-standalone with every backend library installed from the
// platform's lock file (locks/packaged-<platform>-<arch>.txt) minus files the
// backend never runs (pruneSitePackages), NLTK's punkt_tab sentence data for
// alignment (scripts/fetch_nltk_data.py), app/ sources, the diarization model (models/speaker-diarization-community-1,
// checked against its SHA256SUMS), all Python code precompiled, ffmpeg, and the GPU download manifest
// (Linux, Windows). The packaged app installs nothing by itself.
//
// Run before building:  node scripts/bundle-backend.js
// Or via npm:           npm run bundle-backend
//
// The Python tarball and the punkt_tab archive are cached in backend-dist/; python-dist/ is re-extracted
// on every run so libraries from an older lock never linger. Lock files are
// regenerated with scripts/lock-backend.js.

const crypto        = require('crypto')
const fs            = require('fs')
const path          = require('path')
const { spawnSync } = require('child_process')

const PYTHON_VERSION = '3.12.10'
const RELEASE_DATE   = '20250517'

// Platforms the installers are built for (.github/workflows/build.yml).
const FILENAME = {
  'darwin-arm64': `cpython-${PYTHON_VERSION}+${RELEASE_DATE}-aarch64-apple-darwin-install_only.tar.gz`,
  'win32-x64':    `cpython-${PYTHON_VERSION}+${RELEASE_DATE}-x86_64-pc-windows-msvc-install_only.tar.gz`,
  'linux-x64':    `cpython-${PYTHON_VERSION}+${RELEASE_DATE}-x86_64-unknown-linux-gnu-install_only.tar.gz`,
}
const BUILD_TARGETS = Object.keys(FILENAME)

// Platforms with an optional in-app GPU download (the CUDA build of PyTorch);
// macOS has no CUDA. The manifests are written by scripts/lock-backend.js.
const GPU_TARGETS = ['linux-x64', 'win32-x64']

const BASE_URL = `https://github.com/indygreg/python-build-standalone/releases/download/${RELEASE_DATE}/`

const ROOT    = path.resolve(__dirname, '..')
const DEST    = path.join(ROOT, 'backend-dist')
const PY_DIST = path.join(DEST, 'python-dist')

function lockPath(key) {
  return path.join(ROOT, 'locks', `packaged-${key}.txt`)
}

function gpuManifestPath(key) {
  return path.join(ROOT, 'locks', `gpu-${key}.json`)
}

// backend-dist/gpu-manifest.json: what the app downloads for GPU acceleration.
// Absent on platforms without one, so a stale copy from another build is removed.
function copyGpuManifest(key, dest) {
  const out = path.join(dest, 'gpu-manifest.json')
  if (GPU_TARGETS.includes(key)) fs.copyFileSync(gpuManifestPath(key), out)
  else fs.rmSync(out, { force: true })
}

// Microsoft Visual C++ 2015–2022 runtime (x64), which the Windows wheels
// (torch, ctranslate2, onnxruntime, …) link against. python-build-standalone
// ships only vcruntime140*.dll and a clean Windows has no msvcp140.dll, so the
// Windows build copies the whole set from the build machine next to python.exe
// (app-local deployment; the vcruntime140*.dll from the archive are replaced
// so the C runtime is never older than the C++ library).
const VC_RUNTIME_DLLS = [
  'msvcp140.dll', 'msvcp140_1.dll', 'msvcp140_2.dll',
  'msvcp140_atomic_wait.dll', 'msvcp140_codecvt_ids.dll',
  'vcruntime140.dll', 'vcruntime140_1.dll',
  'concrt140.dll', 'vcomp140.dll',
]

function copyVcRuntime(pyDist, systemDir) {
  const missing = VC_RUNTIME_DLLS.filter(name => !fs.existsSync(path.join(systemDir, name)))
  if (missing.length) {
    throw new Error(`Missing in ${systemDir}: ${missing.join(', ')}. ` +
      'Install the Microsoft Visual C++ Redistributable (x64) on the build machine: ' +
      'https://aka.ms/vs/17/release/vc_redist.x64.exe')
  }
  for (const name of VC_RUNTIME_DLLS) fs.copyFileSync(path.join(systemDir, name), path.join(pyDist, name))
}

// Layout of an extracted python-build-standalone install_only archive.
function pythonLayout(pyDist, platform = process.platform) {
  return platform === 'win32'
    ? { exe: path.join(pyDist, 'python.exe'),      lib: path.join(pyDist, 'Lib') }
    : { exe: path.join(pyDist, 'bin', 'python3'),  lib: path.join(pyDist, 'lib', `python${PYTHON_VERSION.split('.').slice(0, 2).join('.')}`) }
}

// ── helpers ───────────────────────────────────────────────────────────────────

async function download(url, dest) {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`HTTP ${res.status} downloading ${url}`)
  const buf = await res.arrayBuffer()
  fs.writeFileSync(dest, Buffer.from(buf))
}

function copyDir(src, dst, exclude = []) {
  fs.mkdirSync(dst, { recursive: true })
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (exclude.includes(entry.name)) continue
    const s = path.join(src, entry.name)
    const d = path.join(dst, entry.name)
    if (entry.isDirectory()) copyDir(s, d, exclude)
    else fs.copyFileSync(s, d)
  }
}

// The diarization model of the app, committed with its LICENSE and NOTICE
// (pyannote speaker-diarization-community-1, CC BY 4.0). It goes next to app/,
// where app/diarization_model.py looks for it.
const DIARIZATION_MODEL = path.join('models', 'speaker-diarization-community-1')
const DIARIZATION_ATTRIBUTION = ['LICENSE', 'NOTICE', 'SHA256SUMS']

// SHA256SUMS of a model folder → Map of relative path → sha256.
function readModelSums(dir) {
  const sums = new Map()
  for (const line of fs.readFileSync(path.join(dir, 'SHA256SUMS'), 'utf8').split('\n')) {
    const match = line.match(/^([0-9a-f]{64}) [ *](.+)$/)
    if (match) sums.set(match[2], match[1])
  }
  return sums
}

// Copies the model into <dest>/models/…, only files SHA256SUMS lists and the
// attribution; throws for a file that is missing or differs (a broken checkout,
// a Git LFS pointer) and for missing attribution, which the license requires.
function copyDiarizationModel(dest, src = path.join(ROOT, DIARIZATION_MODEL)) {
  for (const name of DIARIZATION_ATTRIBUTION) {
    if (!fs.existsSync(path.join(src, name))) throw new Error(`Diarization model: ${name} is missing from ${src}`)
  }
  const sums = readModelSums(src)
  if (sums.size === 0) throw new Error(`Diarization model: SHA256SUMS in ${src} lists no files`)
  for (const [file, hash] of sums) {
    const from = path.join(src, file)
    if (!fs.existsSync(from)) throw new Error(`Diarization model: ${file} is missing from ${src}`)
    const actual = crypto.createHash('sha256').update(fs.readFileSync(from)).digest('hex')
    if (actual !== hash) throw new Error(`Diarization model: ${file} differs from SHA256SUMS`)
  }
  const out = path.join(dest, DIARIZATION_MODEL)
  fs.rmSync(out, { recursive: true, force: true })
  for (const file of [...sums.keys(), ...DIARIZATION_ATTRIBUTION]) {
    fs.mkdirSync(path.dirname(path.join(out, file)), { recursive: true })
    fs.copyFileSync(path.join(src, file), path.join(out, file))
  }
}

// Removes what the backend never runs from an installed site-packages: every
// test suite (directories named tests/test), torch's C++ headers and the test
// programs torch ships in torch/bin (torch_shm_manager stays). Name patterns
// only, since torch/bin differs per platform. Returns the bytes removed.
const TORCH_TEST_PROGRAM = /(^test_|^tutorial_|Test(\.exe)?$|^protoc)/

function pruneSitePackages(sitePackages) {
  const sizeOf = p => {
    const st = fs.lstatSync(p)
    if (!st.isDirectory()) return st.size
    return fs.readdirSync(p).reduce((sum, name) => sum + sizeOf(path.join(p, name)), 0)
  }
  let removed = 0
  const remove = p => { removed += sizeOf(p); fs.rmSync(p, { recursive: true, force: true }) }

  const torch = path.join(sitePackages, 'torch')
  if (fs.existsSync(path.join(torch, 'include'))) remove(path.join(torch, 'include'))
  const torchBin = path.join(torch, 'bin')
  if (fs.existsSync(torchBin)) {
    for (const name of fs.readdirSync(torchBin)) {
      if (TORCH_TEST_PROGRAM.test(name)) remove(path.join(torchBin, name))
    }
  }

  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const p = path.join(dir, entry.name)
      if (dir !== sitePackages && (entry.name === 'tests' || entry.name === 'test')) remove(p)
      else walk(p)
    }
  }
  walk(sitePackages)
  return removed
}

function run(cmd, args) {
  const res = spawnSync(cmd, args, { stdio: 'inherit' })
  if (res.error) throw res.error
  return res.status
}

// ── main ──────────────────────────────────────────────────────────────────────

async function main() {
  const tar       = require('tar')
  const ffmpegSrc = require('ffmpeg-static')

  const key      = `${process.platform}-${process.arch}`
  const filename = FILENAME[key]
  if (!filename) {
    console.error(`Unsupported platform: ${key}`)
    console.error(`Supported: ${BUILD_TARGETS.join(', ')}`)
    process.exit(1)
  }
  const lock = lockPath(key)
  if (!fs.existsSync(lock)) {
    console.error(`No lock file for ${key}: ${path.relative(ROOT, lock)} (run node scripts/lock-backend.js)`)
    process.exit(1)
  }

  fs.mkdirSync(DEST, { recursive: true })

  // ── Python interpreter (tarball cached, always re-extracted) ─────────────
  const tarball = path.join(DEST, filename)

  if (!fs.existsSync(tarball)) {
    console.log(`Downloading ${filename}…`)
    await download(BASE_URL + filename, tarball)
    console.log('Download complete.')
  } else {
    console.log('Tarball cached, skipping download.')
  }

  console.log('Extracting Python…')
  fs.rmSync(PY_DIST, { recursive: true, force: true })
  fs.mkdirSync(PY_DIST, { recursive: true })
  await tar.x({ file: tarball, cwd: PY_DIST, strip: 1 })

  const { exe, lib } = pythonLayout(PY_DIST)

  if (process.platform === 'win32') {
    console.log('Copying the Visual C++ runtime…')
    copyVcRuntime(PY_DIST, path.join(process.env.SystemRoot || 'C:\\Windows', 'System32'))
  }

  // ── Libraries from the lock file ─────────────────────────────────────────
  console.log(`Installing libraries from ${path.relative(ROOT, lock)}…`)
  const pipStatus = run(exe, [
    '-m', 'pip', 'install',
    '--no-deps', '--require-hashes', '--only-binary=:all:',
    '--no-compile', '--no-warn-script-location', '--disable-pip-version-check',
    '-r', lock,
  ])
  if (pipStatus !== 0) throw new Error(`pip install exited with code ${pipStatus}`)

  const sitePackages = path.join(lib, 'site-packages')
  console.log('Removing test suites and torch headers…')
  const prunedMiB = pruneSitePackages(sitePackages) / 1048576
  console.log(`Removed ${prunedMiB.toFixed(0)} MiB.`)

  // ── Sentence data for alignment (python-dist/nltk_data, archive cached) ──
  console.log('Installing NLTK punkt_tab…')
  const nltkStatus = run(exe, [path.join(ROOT, 'scripts', 'fetch_nltk_data.py'), '--cache', DEST])
  if (nltkStatus !== 0) throw new Error(`fetch_nltk_data.py exited with code ${nltkStatus}`)

  // ── App source (always refreshed) ────────────────────────────────────────
  console.log('Copying app source…')
  fs.rmSync(path.join(DEST, 'app'), { recursive: true, force: true })
  copyDir(path.join(ROOT, 'app'), path.join(DEST, 'app'), ['__pycache__'])

  // ── Diarization model (always refreshed, checked against SHA256SUMS) ─────
  console.log('Copying the diarization model…')
  copyDiarizationModel(DEST)

  // ── Precompile ───────────────────────────────────────────────────────────
  // unchecked-hash .pyc are never revalidated against source mtimes, so they
  // are used as is inside the read-only AppImage / .app and after NSIS copies
  // the files. Libraries and app/ must compile cleanly; the stdlib carries a
  // few files that never compile (e.g. Tix demo scripts), so only warn there.
  console.log('Precompiling Python code…')
  const compile = dirs => run(exe, ['-m', 'compileall', '-q', '-j', '0', '--invalidation-mode', 'unchecked-hash', ...dirs])
  if (compile([sitePackages, path.join(DEST, 'app')]) !== 0) {
    throw new Error('compileall failed for site-packages or app/')
  }
  if (compile(['-x', '[\\\\/]site-packages[\\\\/]', lib]) !== 0) {
    console.warn('Some standard library files did not compile (ignored).')
  }

  // ── ffmpeg binary ─────────────────────────────────────────────────────────
  console.log('Copying ffmpeg…')
  const binDir   = path.join(DEST, 'bin')
  const ffmpegDst = path.join(binDir, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg')
  fs.mkdirSync(binDir, { recursive: true })
  fs.copyFileSync(ffmpegSrc, ffmpegDst)
  fs.chmodSync(ffmpegDst, 0o755)

  // ── GPU manifest ─────────────────────────────────────────────────────────
  copyGpuManifest(key, DEST)

  console.log('backend-dist ready.')
}

module.exports = {
  BUILD_TARGETS, GPU_TARGETS, VC_RUNTIME_DLLS,
  copyDiarizationModel, copyGpuManifest, copyVcRuntime, gpuManifestPath, readModelSums, lockPath, pruneSitePackages, pythonLayout,
}

if (require.main === module) {
  main().catch(err => { console.error(err.message); process.exit(1) })
}
