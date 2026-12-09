#!/usr/bin/env node
'use strict'

// Builds the macOS capture helper (Core Audio tap and microphone):
//   native/macos/sonorus-capture/main.swift → electron/resources/mac/sonorus-capture
//
// Run before packaging for macOS:  npm run build:capture
//
// Without -target, swiftc takes the macOS it runs on as the helper's minimum:
// built on macOS 26, the helper links Swift libraries that older systems lack
// and dyld refuses to start it there. So the target comes from the app's own
// minimum (build.mac.minimumSystemVersion), and after the build the minimum
// recorded in the binary is read back with vtool and must not be higher.
// arm64 only, like the release build. Needs Xcode Command Line Tools.

const fs            = require('fs')
const path          = require('path')
const { spawnSync } = require('child_process')

const ROOT = path.resolve(__dirname, '..')
const SRC  = path.join(ROOT, 'native', 'macos', 'sonorus-capture', 'main.swift')
const OUT  = path.join(ROOT, 'electron', 'resources', 'mac', 'sonorus-capture')
const pkg  = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
const MIN_MACOS = pkg.build.mac.minimumSystemVersion
const FRAMEWORKS = ['AVFoundation', 'CoreAudio', 'Foundation']

function compileCommand(src = SRC, out = OUT, minMacos = MIN_MACOS) {
  return {
    cmd: 'swiftc',
    args: ['-O', '-target', `arm64-apple-macos${minMacos}`, src,
           ...FRAMEWORKS.flatMap(fw => ['-framework', fw]), '-o', out],
  }
}

// The minimum macOS from the LC_BUILD_VERSION that vtool -show-build prints.
function parseMinos(text) {
  const m = /^\s*minos\s+(\d+(?:\.\d+)*)\s*$/m.exec(text)
  return m ? m[1] : null
}

function versionAbove(a, b) {
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0, y = pb[i] || 0
    if (x !== y) return x > y
  }
  return false
}

function run(cmd, args) {
  console.log(`> ${cmd} ${args.join(' ')}`)
  const r = spawnSync(cmd, args, { stdio: 'inherit' })
  if (r.status !== 0) process.exit(r.status || 1)
}

function main() {
  if (process.platform !== 'darwin') {
    console.error('The macOS capture helper builds only on macOS (swiftc from Xcode Command Line Tools).')
    process.exit(1)
  }
  fs.mkdirSync(path.dirname(OUT), { recursive: true })
  const { cmd, args } = compileCommand()
  run(cmd, args)

  const rel = path.relative(ROOT, OUT)
  const r = spawnSync('vtool', ['-show-build', OUT], { encoding: 'utf8' })
  const minos = r.status === 0 ? parseMinos(r.stdout) : null
  if (!minos) {
    console.error(`Could not read the minimum macOS of ${rel} with vtool -show-build.`)
    process.stderr.write(r.stderr || '')
    process.exit(1)
  }
  if (versionAbove(minos, MIN_MACOS)) {
    console.error(`${rel} needs macOS ${minos}, but the app supports macOS ${MIN_MACOS}.`)
    process.exit(1)
  }
  console.log(`Built ${rel} (minimum macOS ${minos})`)
}

module.exports = { compileCommand, parseMinos, versionAbove, OUT }

if (require.main === module) main()
