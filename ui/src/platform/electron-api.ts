// What electron/preload.js exposes. A build test keeps the keys the same.
import type { Calendar } from '../api/types'

export type ExportFormat = 'txt' | 'md' | 'json'
export type ExportSpeakerLabel = 'name' | 'handle'

export type ExportRequest = {
  title: string
  format: ExportFormat
  text: string
}

// The audio of a recording, which the backend makes into an mp3.
export type AudioExportRequest = {
  title: string
  transcriptId: number
}

export type ExportResult = { status: 'saved' | 'canceled' } | { status: 'failed'; message: string }

export type ElectronSettings = {
  scale: number
  transcribeLang: string
  transcribeModel: string | null
  transcribeModelHistory: string[]
  // What goes into an export, as picked in its Options: the transcript and the note
  // each on or off, and how the transcript reads.
  exportTranscript: boolean
  exportTimestamps: boolean
  exportSpeakers: boolean
  // A speaker in an export: by name, or by @handle where they have one.
  exportSpeakerLabel: ExportSpeakerLabel
  exportNotes: boolean
  // Highlighted words marked in the text, their comments listed.
  exportHighlights: boolean
  // What a live recording takes, as the New recording dialog last started it.
  recordingAudioSource: 'mic' | 'system' | 'both'
  // Null is the default microphone, or the default system audio source.
  recordingMicDevice: string | null
  recordingSystemDevice: string | null
  // The recordings opened last, newest first.
  recentTranscriptIds: number[]
  // 'system' follows the OS.
  theme: ThemeSource
  // Closing the window keeps the app running in the tray (electron/tray.js).
  closeToTray: boolean
  // Every notification of the main process, the tray notice included.
  notifications: boolean
  // Notifications of transcriptions that finished or failed, while the window is not in front.
  notifyTranscriptions: boolean
  // A notification when another app has held a microphone for a while: a call may
  // have started (electron/recording-prompts.js).
  promptStart: boolean
  // For any app, or only for the apps in promptStartSelected (their ids).
  promptStartApps: 'any' | 'selected'
  promptStartSelected: string[]
  // When a call seems to have ended during a recording: a notification, a stop, or nothing.
  promptEnd: 'suggest' | 'auto' | 'off'
  // The width the user dragged the right panel to; null is the narrowest.
  inspectorWidth: number | null
  // The width the user dragged the left panel to; null is the narrowest.
  sidebarWidth: number | null
  // The note in the centre and the transcript in the right panel, rather than the other way round.
  notesInCentre: boolean
  // Rough text while a recording runs, by a small Whisper model on the CPU (Settings → Models).
  liveTranscription: boolean
  liveTranscriptionModel: string
  // Where a week starts, in the sidebar's This week and in the calendars; 'auto' follows the locale.
  firstDayOfWeek: FirstDayOfWeek
  // The sections of the sidebar's list folded by the user, by title.
  collapsedSections: string[]
}

export type FirstDayOfWeek = 'auto' | 'monday' | 'sunday' | 'saturday'

// What a click on a notification asks the window to open.
export type WindowIntent =
  | { dialog: 'new-recording'; app: string | null }
  | { dialog: 'stop-recording' }
  // A transcription finished, or failed (electron/job-notices.js).
  | { open: 'recording'; transcriptId: number }
  | { open: 'job'; jobId: string }
  | { open: 'alignment-model'; language: string }

// An app that held a microphone long enough to suggest a recording.
export type MicApp = { id: string; name: string }

export type ThemeSource = 'system' | 'light' | 'dark'

// Where a capture permission is given: the microphone, or system audio (macOS).
export type PrivacySettingsKind = 'microphone' | 'system-audio'

// The last notification the system did not show, and its error (electron/notifications.js).
export type NotificationRefusal = { title: string; error: string }

// What the calendar calls of main answer: the calendar as GET /calendars lists it, or
// why it was not added; a file dialog closed without a pick answers canceled.
export type CalendarResult =
  | { calendar: Calendar; error?: undefined; canceled?: undefined }
  | { error: string; calendar?: undefined; canceled?: undefined }
  | { canceled: true; calendar?: undefined; error?: undefined }

export type ElectronAPI = {
  // Resolves once the backend the app started answers; until then the page shows that
  // the app is starting and makes no request to it (ui/src/platform/backend-ready.ts).
  whenBackendReady: () => Promise<void>
  getPlatform: () => Promise<string>
  getAppVersion: () => Promise<string>
  // Whether the system shows a tray to keep the app in when its window closes.
  getTrayAvailable: () => Promise<boolean>
  openFiles: () => Promise<string[]>
  getFilePath: (file: File) => string
  readSettings: () => Promise<ElectronSettings>
  writeSettings: (data: ElectronSettings) => Promise<void>
  setZoom: (factor: number) => Promise<void>
  // Sets the theme of the window: its frame, and prefers-color-scheme in the page.
  setTheme: (source: ThemeSource) => Promise<void>
  writeClipboard: (text: string) => Promise<void>
  // The save dialog for this format, then the text into the file picked there.
  saveExport: (request: ExportRequest) => Promise<ExportResult>
  // The save dialog for mp3, then the recording's audio into the file picked there.
  // onWriting: the dialog closed and the audio is on its way, which takes a while.
  saveAudioExport: (request: AudioExportRequest, onWriting?: () => void) => Promise<ExportResult>
  restartBackend: () => Promise<void>
  // '' once the file manager opened the models folder, else why it did not.
  showModelsFolder: () => Promise<string>
  // A link of a note, in the user's browser or mail app: true once handed over,
  // false for an address that is not http, https or mailto.
  openLink: (address: string) => Promise<boolean>
  // The documentation page of the authors and licences of what the app ships, in the browser.
  openThirdPartyComponents: () => Promise<void>
  // Whether this OS has a settings page where the permission of kind is given.
  canOpenPrivacySettings: (kind: PrivacySettingsKind) => Promise<boolean>
  // That page, in the system's settings: true once handed over, false where there is none.
  openPrivacySettings: (kind: PrivacySettingsKind) => Promise<boolean>
  // Called before the window closes or the app quits, and waited for: saves what
  // still waits. Returns what stops listening.
  onWindowClosing: (callback: () => Promise<void>) => () => void
  setWindowDimmed: (dimmed: boolean, startedAt: number) => void
  // The dialog a notification asked for, once; null when none waits.
  takeWindowIntent: () => Promise<WindowIntent | null>
  // Called when an intent waits for the open window; returns what stops listening.
  onWindowIntent: (callback: () => void) => () => void
  // Calendars: main keeps their addresses, encrypted, and fetches them (electron/calendars.js).
  addCalendarUrl: (address: string, name?: string) => Promise<CalendarResult>
  // The open dialog for an .ics file, then the calendar from it.
  addCalendarFile: () => Promise<CalendarResult>
  // The open dialog again, for a calendar of a file: its events from the new file.
  replaceCalendarFile: (id: string) => Promise<CalendarResult>
  // One calendar, or every one; resolves once done, one at a time.
  refreshCalendars: (id?: string) => Promise<void>
  removeCalendar: (id: string) => Promise<Record<string, never>>
  getMicApps: () => Promise<MicApp[]>
  // Null once a notification shows again.
  getNotificationRefusal: () => Promise<NotificationRefusal | null>
  // Called when that changes; returns what stops listening.
  onNotificationRefusal: (callback: () => void) => () => void
}

declare global {
  interface Window {
    electronAPI: ElectronAPI
  }
}
