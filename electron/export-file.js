// Saves an export of a recording. The window hands over the format picked in its
// menu and the text, or for its audio the recording's id, never a path: the file is
// the one picked in the save dialog. The dialog offers that format only, as Electron
// does not report a file type changed in it.

const { randomBytes } = require('crypto')
const fs = require('fs')
const http = require('http')
const path = require('path')
const { pipeline } = require('stream/promises')
const { dialogFolder, rememberDialogFolder } = require('./dialog-folder')

const EXPORT_FORMATS = [
  { id: 'txt', name: 'Plain text' },
  { id: 'md', name: 'Markdown' },
  { id: 'json', name: 'JSON' },
]
const NAME_MAX_LENGTH = 120
// Linux and macOS count a name in UTF-8 bytes, Windows in UTF-16 units, which are never more.
const NAME_MAX_BYTES = 255

// The title as a file name on every system.
function exportFileName(title, format) {
  const safe = String(title ?? '')
    .replace(/[/\\:*?"<>|\p{Cc}]/gu, ' ')
    .replace(/\s+/g, ' ')
  // By whole characters: an emoji is two UTF-16 units.
  const characters = [...safe].slice(0, NAME_MAX_LENGTH)
  while (Buffer.byteLength(`${characters.join('')}.${format}`) > NAME_MAX_BYTES) characters.pop()
  const name = characters.join('').replace(/^[\s.]+|[\s.]+$/g, '')
  return `${name || 'Transcript'}.${format}`
}

// The format was picked before the dialog: a name that does not end in it gets its
// extension, so a file never holds something other than its name says.
function exportTarget(chosen, format) {
  if (chosen.toLowerCase().endsWith(`.${format}`)) return { filePath: chosen, extended: false }
  return { filePath: `${chosen}.${format}`, extended: true }
}

// Written next to the file and renamed over it: a write that fails halfway, as on a
// full disk, leaves what was there. As a write in place would, it goes through a link,
// keeps the permissions and refuses a file that may not be written. write(temporary,
// mode) makes the new file.
async function replaceFile(chosen, write) {
  let filePath = chosen
  let mode
  try {
    filePath = await fs.promises.realpath(chosen)
    await fs.promises.access(filePath, fs.constants.W_OK)
    mode = (await fs.promises.stat(filePath)).mode & 0o777
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  const temporary = path.join(path.dirname(filePath), `.sonorus-export-${randomBytes(6).toString('hex')}.tmp`)
  try {
    await write(temporary, mode)
    // Past the umask. A file system without permissions (FAT) may refuse it.
    if (mode !== undefined) await fs.promises.chmod(temporary, mode).catch(() => {})
    await fs.promises.rename(temporary, filePath)
  } catch (error) {
    await fs.promises.rm(temporary, { force: true }).catch(() => {})
    // The file picked is the one the user knows.
    error.message = error.message.replaceAll(temporary, filePath)
    throw error
  }
}

// The dialog asks before replacing the name it was given. A name extended here is
// another one, so asking about it is left to confirmReplace. → the file to write, or
// null when the user cancelled.
async function pickTarget(title, known, { showSaveDialog, confirmReplace, statePath }) {
  const name = exportFileName(title, known.id)
  const folder = dialogFolder(statePath)
  const { canceled, filePath: chosen } = await showSaveDialog({
    defaultPath: folder ? path.join(folder, name) : name,
    filters: [{ name: known.name, extensions: [known.id] }],
    properties: ['createDirectory', 'showOverwriteConfirmation'],
  })
  if (canceled || !chosen) return null
  const target = exportTarget(chosen, known.id)
  if (target.extended && fs.existsSync(target.filePath) && !(await confirmReplace(target.filePath))) return null
  return target.filePath
}

async function saveTo(filePath, write, statePath) {
  try {
    await replaceFile(filePath, write)
  } catch (error) {
    return { status: 'failed', message: error.message }
  }
  rememberDialogFolder(statePath, filePath)
  return { status: 'saved' }
}

async function saveExport(request, deps) {
  const { title, format, text } = request ?? {}
  const known = EXPORT_FORMATS.find(({ id }) => id === format)
  if (!known || typeof text !== 'string') return { status: 'failed', message: 'Nothing to write' }
  let filePath
  try {
    filePath = await pickTarget(title, known, deps)
  } catch (error) {
    return { status: 'failed', message: error.message }
  }
  if (!filePath) return { status: 'canceled' }
  return saveTo(filePath, (temporary, mode) => fs.promises.writeFile(temporary, text, { encoding: 'utf8', mode, flush: true }), deps.statePath)
}

const AUDIO_FORMAT = { id: 'mp3', name: 'MP3 audio' }
// Encoding a long recording takes the backend a while before the first byte; past
// this long without one, something is wrong.
const AUDIO_IDLE_MS = 10 * 60 * 1000

// The body of a GET to the backend into a file. Rejects on an error status, with
// the backend's detail, or when the connection breaks off.
function downloadFromBackend(url, filePath, mode, { idleMs = AUDIO_IDLE_MS } = {}) {
  return new Promise((resolve, reject) => {
    const request = http.get(url, { timeout: idleMs }, response => {
      if (response.statusCode !== 200) {
        let body = ''
        response.setEncoding('utf8')
        response.on('data', chunk => { body += chunk })
        response.on('end', () => {
          let detail
          try { detail = JSON.parse(body).detail } catch { /* not JSON */ }
          reject(new Error(typeof detail === 'string' ? detail : `The backend answered ${response.statusCode}`))
        })
        response.on('error', reject)
        return
      }
      const file = fs.createWriteStream(filePath, { mode, flush: true })
      pipeline(response, file).then(() => {
        // A body cut short ends without an error on some versions: count the bytes.
        const expected = Number(response.headers['content-length'])
        if (Number.isFinite(expected) && file.bytesWritten !== expected) reject(new Error('The audio stopped before its end'))
        else resolve()
      }, reject)
    })
    request.on('timeout', () => request.destroy(new Error('The backend did not answer')))
    request.on('error', reject)
  })
}

// The audio of a recording as an mp3, which the backend makes from its file.
// onWriting says the dialog closed and the file is on its way.
async function saveAudioExport(request, { backendUrl, download = downloadFromBackend, onWriting, ...deps }) {
  const { title, transcriptId } = request ?? {}
  if (!Number.isSafeInteger(transcriptId) || transcriptId < 0) return { status: 'failed', message: 'No recording to export' }
  let filePath
  try {
    filePath = await pickTarget(title, AUDIO_FORMAT, deps)
  } catch (error) {
    return { status: 'failed', message: error.message }
  }
  if (!filePath) return { status: 'canceled' }
  onWriting?.()
  return saveTo(filePath, (temporary, mode) => download(`${backendUrl}/transcripts/${transcriptId}/audio/mp3`, temporary, mode), deps.statePath)
}

module.exports = { EXPORT_FORMATS, downloadFromBackend, exportFileName, exportTarget, saveAudioExport, saveExport }
