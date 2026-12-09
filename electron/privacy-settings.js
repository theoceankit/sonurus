// Open System Settings in a toast about a capture permission (a microphone refused
// or its prompt left unanswered, system audio that gave only silence) opens the page
// of the system's settings where the permission is given. The page names only what
// to allow; the addresses are here, so the window can open nothing else. They open
// an app of the system, not a server.
const PAGES = {
  darwin: {
    microphone: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
    // Screen & System Audio Recording, the list where System Audio Recording Only is.
    'system-audio': 'x-apple.systempreferences:com.apple.preference.security?Privacy_AudioCapture',
  },
  win32: {
    microphone: 'ms-settings:privacy-microphone',
  },
}

// The address for kind "microphone" or "system-audio" on this OS; null where there is none.
function privacySettingsUrl(platform, kind) {
  const pages = Object.hasOwn(PAGES, platform) ? PAGES[platform] : null
  return pages && typeof kind === 'string' && Object.hasOwn(pages, kind) ? pages[kind] : null
}

// → true once handed to the system, false for a kind without a page on this OS.
async function openPrivacySettings(kind, { platform, openExternal }) {
  const url = privacySettingsUrl(platform, kind)
  if (!url) return false
  await openExternal(url)
  return true
}

module.exports = { privacySettingsUrl, openPrivacySettings }
