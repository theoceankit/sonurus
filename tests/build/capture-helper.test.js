'use strict'

// Windows captures system audio with the bundled WASAPI loopback helper
// (native/windows/sonorus-capture). It is built before packaging, shipped as
// resources/win/sonorus-capture.exe and handed to the backend like the macOS
// helper. Like the macOS helper, it is compiled only by the release build.

const test   = require('node:test')
const assert = require('node:assert/strict')
const fs     = require('fs')
const path   = require('path')

const ROOT = path.resolve(__dirname, '..', '..')
const pkg  = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const { compileCommand, upToDate } = require(path.join(ROOT, 'scripts', 'build-capture-win.js'))

test('the helper source is in the repository', () => {
  assert.ok(fs.existsSync(path.join(ROOT, 'native', 'windows', 'sonorus-capture', 'main.cpp')))
})

test('the Windows build ships the helper as resources/win/sonorus-capture.exe', () => {
  const entry = pkg.build.extraResources.find(r => r.to === 'win/')
  assert.ok(entry, 'no extraResources entry for win/')
  assert.equal(path.normalize(entry.from), path.normalize('electron/resources/win/'))
  assert.deepEqual(entry.filter, ['sonorus-capture.exe'])
})

test('npm run build:win builds the helper first', () => {
  assert.ok(pkg.scripts['build:capture:win'].includes('scripts/build-capture-win.js'))
  assert.ok(pkg.scripts['build:win'].startsWith('npm run build:capture:win && '))
})

test('CI builds the helper only before packaging Windows, not in the test job', () => {
  const build = read('.github/workflows/build.yml')
  const win = build.slice(build.indexOf('build-win:'))
  const helper = win.indexOf('npm run build:capture:win')
  assert.ok(helper > 0, 'build-win does not build the helper')
  assert.ok(helper < win.indexOf('electron-builder --win'), 'helper must be built before electron-builder')

  const tests = read('.github/workflows/tests.yml')
  assert.ok(!tests.includes('build:capture'), 'tests.yml compiles a capture helper; it is built only for releases')
})

test('MSVC build links the C runtime statically (no VC++ runtime needed)', () => {
  const { cmd, args } = compileCommand('msvc', 'main.cpp', 'out.exe', 'obj')
  assert.equal(cmd, 'cl')
  assert.ok(args.includes('/MT'))
  assert.ok(args.includes('/O2'))
  assert.ok(args.includes('ole32.lib'))
  assert.ok(args.includes('version.lib'), 'the microphone watch reads exe descriptions')
  assert.ok(args.includes('shell32.lib'), 'the microphone watch looks up the names of packaged apps')
})

test('mingw cross build is static and Unicode (wmain)', () => {
  const { cmd, args } = compileCommand('mingw', 'main.cpp', 'out.exe')
  assert.equal(cmd, 'x86_64-w64-mingw32-g++')
  for (const flag of ['-static', '-municode', '-O2', '-lole32', '-lversion', '-lshell32']) assert.ok(args.includes(flag), flag)
  assert.equal(args[args.indexOf('-o') + 1], 'out.exe')
})

test('the backend gets the helper path on Windows too', () => {
  const src = read('electron/backend.js')
  assert.ok(src.includes("'win', 'sonorus-capture.exe'"), 'backend.js does not point at win/sonorus-capture.exe')
})

test('the built helper is not committed', () => {
  assert.ok(read('.gitignore').split('\n').includes('electron/resources/win/sonorus-capture.exe'))
})

test('without a compiler, an existing helper is kept only if it is not older than its source', t => {
  const os = require('os')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sonorus-helper-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const src = path.join(dir, 'main.cpp'), out = path.join(dir, 'sonorus-capture.exe')
  fs.writeFileSync(src, '')
  assert.equal(upToDate(out, src), false, 'no helper yet')
  fs.writeFileSync(out, '')
  fs.utimesSync(src, new Date(1000), new Date(1000))
  assert.equal(upToDate(out, src), true, 'copied in after the source')
  fs.utimesSync(out, new Date(500), new Date(500))
  assert.equal(upToDate(out, src), false, 'stale helper')
})

// The macOS helper records the microphone for the app that started it: the
// system asks the user only if the app says why, and the hardened runtime
// lets the helper use the microphone only with the audio-input entitlement.
test('the macOS app says why it uses the microphone and may use it', () => {
  assert.ok(pkg.build.mac.extendInfo.NSMicrophoneUsageDescription.length > 0)
  assert.ok(read(pkg.build.mac.entitlementsInherit).includes('com.apple.security.device.audio-input'))
})

// The helper taps system audio (Core Audio, macOS 14.2 and newer) for the app
// that started it. Without the reason in Info.plist the system refuses without
// asking and the tap gives silence, with no error.
test('the macOS app says why it records system audio', () => {
  assert.ok(pkg.build.mac.extendInfo.NSAudioCaptureUsageDescription.length > 0)
  assert.ok(read('native/macos/sonorus-capture/main.swift').includes('AudioHardwareCreateProcessTap'))
})

// System audio is a Core Audio tap only, which needs macOS 14.2: the app does
// not start on an older system, and nothing asks for Screen Recording any more.
test('the macOS app needs 14.2 and records no screen', () => {
  assert.equal(pkg.build.mac.minimumSystemVersion, '14.2')
  assert.ok(!read('scripts/build-capture-mac.js').includes('ScreenCaptureKit'))
  assert.ok(!read('native/macos/sonorus-capture/main.swift').includes('ScreenCaptureKit'))
  assert.ok(!read(pkg.build.mac.entitlements).includes('com.apple.security.screen-capture'))
})

// swiftc without -target takes the build machine's macOS as the minimum: a
// helper built on a macOS 26 runner links Swift libraries that older systems
// lack and does not start there. The helper is built for the app's own
// minimum, and the build refuses a helper whose minimum is higher.
const macBuild = () => require(path.join(ROOT, 'scripts', 'build-capture-mac.js'))

test('npm run build:capture builds the macOS helper with scripts/build-capture-mac.js', () => {
  assert.equal(pkg.scripts['build:capture'], 'node scripts/build-capture-mac.js')
  assert.ok(pkg.scripts['build:mac'].startsWith('npm run build:capture && '))
  assert.ok(pkg.scripts['build:all'].startsWith('npm run build:capture && '))
})

test('CI builds the macOS helper before packaging macOS', () => {
  const build = read('.github/workflows/build.yml')
  const mac = build.slice(build.indexOf('build-mac:'), build.indexOf('build-win:'))
  const helper = mac.indexOf('npm run build:capture')
  assert.ok(helper > 0, 'build-mac does not build the helper')
  assert.ok(helper < mac.indexOf('electron-builder --mac'), 'helper must be built before electron-builder')
})

test('the macOS helper is built for the app\'s minimum macOS', () => {
  const { cmd, args } = macBuild().compileCommand('main.swift', 'out')
  assert.equal(cmd, 'swiftc')
  const target = args[args.indexOf('-target') + 1]
  assert.equal(target, `arm64-apple-macos${pkg.build.mac.minimumSystemVersion}`)
  assert.ok(args.includes('-O'))
  for (const fw of ['AVFoundation', 'CoreAudio', 'Foundation']) {
    assert.ok(args.some((a, i) => a === fw && args[i - 1] === '-framework'), fw)
  }
  assert.equal(args[args.indexOf('-o') + 1], 'out')
})

test('the macOS helper goes to electron/resources/mac/sonorus-capture', () => {
  const { OUT } = macBuild()
  assert.equal(path.relative(ROOT, OUT), path.join('electron', 'resources', 'mac', 'sonorus-capture'))
})

test('the minimum macOS of a built helper is read from vtool -show-build', () => {
  const { parseMinos } = macBuild()
  const out = [
    'electron/resources/mac/sonorus-capture:',
    'Load command 9',
    '      cmd LC_BUILD_VERSION',
    '  cmdsize 32',
    ' platform MACOS',
    '    minos 26.0',
    '      sdk 26.5',
    '   ntools 1',
  ].join('\n')
  assert.equal(parseMinos(out), '26.0')
  assert.equal(parseMinos('no build version here'), null)
})

test('versions are compared as numbers', () => {
  const { versionAbove } = macBuild()
  assert.equal(versionAbove('26.0', '14.2'), true)
  assert.equal(versionAbove('14.2', '14.2'), false)
  assert.equal(versionAbove('14.2.0', '14.2'), false)
  assert.equal(versionAbove('14.10', '14.2'), true)
  assert.equal(versionAbove('14.1', '14.2'), false)
  assert.equal(versionAbove('15', '14.2'), true)
})
