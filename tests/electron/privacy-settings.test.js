// Open System Settings in a toast about a capture permission: the page names only
// what to allow, and main opens its own address for it.
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const ROOT = path.resolve(__dirname, '..', '..')
const { privacySettingsUrl, openPrivacySettings } = require(path.join(ROOT, 'electron', 'privacy-settings.js'))

function opener() {
  const opened = []
  return { opened, openExternal: async url => { opened.push(url) } }
}

test('macOS has a page for the microphone and for system audio', () => {
  assert.equal(privacySettingsUrl('darwin', 'microphone'),
    'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone')
  assert.equal(privacySettingsUrl('darwin', 'system-audio'),
    'x-apple.systempreferences:com.apple.preference.security?Privacy_AudioCapture')
})

test('Windows has a page for the microphone only; Linux has none', () => {
  assert.equal(privacySettingsUrl('win32', 'microphone'), 'ms-settings:privacy-microphone')
  assert.equal(privacySettingsUrl('win32', 'system-audio'), null)
  assert.equal(privacySettingsUrl('linux', 'microphone'), null)
  assert.equal(privacySettingsUrl('linux', 'system-audio'), null)
})

test('the page of a kind opens, and anything else opens nothing', async () => {
  const system = opener()
  assert.equal(await openPrivacySettings('microphone', { platform: 'darwin', ...system }), true)
  for (const kind of ['camera', 'https://example.com', '', null, 42, 'toString', '__proto__']) {
    assert.equal(await openPrivacySettings(kind, { platform: 'darwin', ...system }), false, String(kind))
  }
  assert.equal(await openPrivacySettings('system-audio', { platform: 'win32', ...system }), false)
  assert.deepEqual(system.opened, ['x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone'])
})
