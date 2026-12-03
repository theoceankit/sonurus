// A link in a note opens in the user's own browser or mail app on Ctrl/⌘+click.
// Only web and mail addresses: a file: or app: link from a note must not run
// anything on the computer.
const OPENABLE = new Set(['http:', 'https:', 'mailto:'])

function openableLink(address) {
  if (typeof address !== 'string') return null
  try {
    const url = new URL(address)
    return OPENABLE.has(url.protocol) ? url.href : null
  } catch {
    return null
  }
}

// → true once handed to the system, false for an address it does not open.
async function openLink(address, { openExternal }) {
  const href = openableLink(address)
  if (!href) return false
  await openExternal(href)
  return true
}

// The page of the documentation with the authors and licences of what the app
// ships, such as the diarization model: Third-party components in Settings opens
// it. Here and not in the UI, whose sources hold no remote addresses.
const THIRD_PARTY_COMPONENTS_URL = 'https://github.com/theoceankit/sonurus/blob/main/docs/third-party-components.md'

function openThirdPartyComponents({ openExternal }) {
  return openExternal(THIRD_PARTY_COMPONENTS_URL)
}

module.exports = { openLink, openableLink, openThirdPartyComponents, THIRD_PARTY_COMPONENTS_URL }
