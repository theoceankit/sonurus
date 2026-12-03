'use strict'

// The diarization model (pyannote speaker-diarization-community-1) is part of the
// repository and of every installer, so speaker separation and voice recognition
// need no download and no Hugging Face account. The installer build copies the
// folder into backend-dist next to app/, where the backend looks for it, and
// refuses files that differ from SHA256SUMS or a folder without its attribution.

const test   = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('crypto')
const fs     = require('fs')
const os     = require('os')
const path   = require('path')

const ROOT   = path.resolve(__dirname, '..', '..')
const bundle = require(path.join(ROOT, 'scripts', 'bundle-backend.js'))
const MODEL  = path.join(ROOT, 'models', 'speaker-diarization-community-1')

const PIPELINE_FILES = [
  'config.yaml',
  'segmentation/pytorch_model.bin',
  'embedding/pytorch_model.bin',
  'plda/plda.npz',
  'plda/xvec_transform.npz',
]

const sha256 = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sonorus-diarization-'))
}

test('the repository holds every file the pipeline loads, as SHA256SUMS lists it', () => {
  const sums = bundle.readModelSums(MODEL)
  for (const file of PIPELINE_FILES) assert.ok(sums.has(file), `${file} must be listed in SHA256SUMS`)
  for (const [file, hash] of sums) assert.equal(sha256(path.join(MODEL, file)), hash, `${file} differs from SHA256SUMS`)
})

test('the weights are real files, not Git LFS pointers', () => {
  for (const file of PIPELINE_FILES.filter(f => f.endsWith('.bin'))) {
    assert.ok(fs.statSync(path.join(MODEL, file)).size > 1_000_000, `${file} is too small to be the weights`)
  }
})

test('the attribution lies next to the weights', () => {
  assert.match(fs.readFileSync(path.join(MODEL, 'LICENSE'), 'utf8'), /^Attribution 4\.0 International/)
  const notice = fs.readFileSync(path.join(MODEL, 'NOTICE'), 'utf8')
  assert.ok(notice.includes('3533c8cf8e369892e6b79ff1bf80f7b0286a54ee'), 'the revision')
  assert.ok(notice.includes('https://huggingface.co/pyannote/speaker-diarization-community-1'), 'the source')
  for (const author of ['Hervé Bredin', 'Alexis Plaquet', 'WeSpeaker', 'BUT Speech@FIT']) assert.ok(notice.includes(author), author)
  assert.match(notice, /Changes:\s+none/)
})

test('git keeps the model out of .gitignore and its bytes unconverted', () => {
  assert.match(fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8'), /^!models\/speaker-diarization-community-1\/\*\*$/m)
  assert.match(fs.readFileSync(path.join(ROOT, '.gitattributes'), 'utf8'), /^models\/speaker-diarization-community-1\/\*\* -text$/m)
})

test('the bundle copies the model next to app/ with its LICENSE and NOTICE', () => {
  const dest = tempDir()
  try {
    bundle.copyDiarizationModel(dest)
    const copied = path.join(dest, 'models', 'speaker-diarization-community-1')
    for (const file of [...PIPELINE_FILES, 'LICENSE', 'NOTICE', 'SHA256SUMS']) {
      assert.ok(fs.existsSync(path.join(copied, file)), `${file} must be in the bundle`)
    }
    for (const [file, hash] of bundle.readModelSums(MODEL)) assert.equal(sha256(path.join(copied, file)), hash, file)
  } finally {
    fs.rmSync(dest, { recursive: true, force: true })
  }
})

test('the bundle refuses a model file that differs from SHA256SUMS', () => {
  const src = tempDir()
  const dest = tempDir()
  try {
    fs.cpSync(MODEL, src, { recursive: true })
    fs.appendFileSync(path.join(src, 'plda', 'plda.npz'), 'x')
    assert.throws(() => bundle.copyDiarizationModel(dest, src), /plda\/plda\.npz/)
  } finally {
    fs.rmSync(src, { recursive: true, force: true })
    fs.rmSync(dest, { recursive: true, force: true })
  }
})

test('the bundle refuses a model without its NOTICE', () => {
  const src = tempDir()
  const dest = tempDir()
  try {
    fs.cpSync(MODEL, src, { recursive: true })
    fs.rmSync(path.join(src, 'NOTICE'))
    assert.throws(() => bundle.copyDiarizationModel(dest, src), /NOTICE/)
  } finally {
    fs.rmSync(src, { recursive: true, force: true })
    fs.rmSync(dest, { recursive: true, force: true })
  }
})

test('main() copies the model into backend-dist', () => {
  const src  = fs.readFileSync(path.join(ROOT, 'scripts', 'bundle-backend.js'), 'utf8')
  const main = src.slice(src.indexOf('async function main()'))
  assert.match(main, /copyDiarizationModel\(DEST\)/)
})
