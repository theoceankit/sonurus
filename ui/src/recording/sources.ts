import { ApiError } from '../api/client'
import type { AudioSource, RefusalCode } from '../api/types'
import type { DeviceOption } from '../components/SourceToggle/SourceToggle'
import type { ElectronSettings, PrivacySettingsKind } from '../platform/electron-api'

// What a live recording takes, the two buttons of the New recording dialog.
export type RecordingSources = { mic: boolean; system: boolean }
export type SourceSetting = ElectronSettings['recordingAudioSource']

// A device in a menu: a backend microphone or source id.
export type { DeviceOption }

// The default microphone. Saved as null.
export const DEFAULT_MIC = 'default-microphone'

export const BOTH_OFF = 'Turn on the microphone or system audio to record.'
export const NO_SYSTEM_AUDIO = 'No system audio can be recorded on this computer'

export function sourcesOf(setting: SourceSetting | undefined): RecordingSources {
  if (setting === 'mic') return { mic: true, system: false }
  if (setting === 'system') return { mic: false, system: true }
  return { mic: true, system: true }
}

// Null with both off: there is nothing to save, and nothing starts.
export function sourceSetting({ mic, system }: RecordingSources): SourceSetting | null {
  if (mic && system) return 'both'
  if (mic) return 'mic'
  if (system) return 'system'
  return null
}

// The default microphone first, then each microphone the backend can record.
export function micOptions(inputs: readonly AudioSource[]): DeviceOption[] {
  return [
    { value: DEFAULT_MIC, label: 'Default microphone' },
    ...inputs.map(({ id, label }) => ({ value: id, label })),
  ]
}

// The backend names each source after its output device, the default output first.
export const systemOptions = (sources: readonly AudioSource[]): DeviceOption[] =>
  sources.map(({ id, label }) => ({ value: id, label }))

// The saved device while it is there, else the first one; null with no devices at all.
export function pickDevice(saved: string | null, options: readonly DeviceOption[]): string | null {
  if (saved && options.some(option => option.value === saved)) return saved
  return options[0]?.value ?? null
}

// Why Start recording is off, or null when a recording may start. System audio that
// cannot be captured does not count as a source.
export function startBlockReason({ sources, systemAvailable, recording }: {
  sources: RecordingSources
  systemAvailable: boolean
  recording: boolean
}): string | null {
  if (recording) return 'A recording is already in progress'
  if (!sources.mic && !(sources.system && systemAvailable)) return BOTH_OFF
  return null
}

// The codes of a microphone the system does not let record: refused, or its macOS
// prompt left unanswered. The message already says where to allow it.
const MIC_PERMISSION: ReadonlySet<RefusalCode> = new Set(['mic_permission_denied', 'mic_permission_unanswered'])

// Why a capture did not start, as the backend says it, and the settings page to offer
// with it: only by the code of the refusal, never by the words of the message.
export function captureStartError(err: unknown): { message: string; settings: PrivacySettingsKind | null } {
  const message = (err instanceof Error ? err.message : String(err)) || 'The capture did not start.'
  const code = err instanceof ApiError ? err.code : null
  return { message, settings: code !== null && MIC_PERMISSION.has(code) ? 'microphone' : null }
}

export function formatElapsed(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = String(total % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`
}
