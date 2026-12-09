import type { ToastOptions } from '../components/Toast/toast-store'
import type { PrivacySettingsKind } from './electron-api'

export type ToastAction = NonNullable<ToastOptions['action']>

// How long a toast about a capture permission stays: it says where to allow it, and
// has a button to reach.
export const PERMISSION_TOAST_MS = 10000

// The button of a toast that opens the page of the system's settings where a capture
// permission is given: "Open System Settings" on macOS, "Open Settings" on Windows.
// Null where this OS has no such page (Linux, system audio on Windows) or no bridge.
export async function privacySettingsAction(kind: PrivacySettingsKind): Promise<ToastAction | null> {
  const bridge = window.electronAPI
  if (!bridge?.canOpenPrivacySettings || !bridge.openPrivacySettings) return null
  const [can, platform] = await Promise.all([
    bridge.canOpenPrivacySettings(kind).catch(() => false),
    bridge.getPlatform().catch(() => ''),
  ])
  if (!can) return null
  return {
    label: platform === 'darwin' ? 'Open System Settings' : 'Open Settings',
    onClick: () => { void bridge.openPrivacySettings(kind).catch(() => false) },
  }
}
