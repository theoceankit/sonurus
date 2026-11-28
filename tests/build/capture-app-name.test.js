'use strict'

// The Windows capture helper builds only for Windows, but how it names an app
// that holds the microphone is plain C++ (app_name.h): it is compiled and run
// here with the host's compiler.

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawnSync } = require('child_process')

const SRC = path.join(__dirname, 'capture-app-name.cpp')
const CXX = ['g++', 'clang++', 'c++'].find(cmd => spawnSync(cmd, ['--version'], { stdio: 'ignore' }).status === 0)

test('the microphone watch names apps by the name a person knows', { skip: !CXX && 'no C++ compiler' }, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sonorus-app-name-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const bin = path.join(dir, process.platform === 'win32' ? 'app-name.exe' : 'app-name')
  const build = spawnSync(CXX, ['-std=c++17', '-Wall', '-Wextra', '-Werror', SRC, '-o', bin], { encoding: 'utf8' })
  assert.equal(build.status, 0, build.stderr)
  const run = spawnSync(bin, [], { encoding: 'utf8' })
  assert.equal(run.status, 0, run.stderr)
})
