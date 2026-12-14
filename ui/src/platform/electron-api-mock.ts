import { markBackendReady } from './backend-ready'
import type { ElectronAPI, ElectronSettings } from './electron-api'
import { DEFAULT_SETTINGS } from './settings'

// Stands in for the preload bridge where there is no Electron: Storybook and
// tests. Settings and the clipboard stay in memory.
export type MockElectronAPI = ElectronAPI & { clipboard: () => string }

export function createMockElectronAPI(changes: Partial<ElectronAPI> = {}): MockElectronAPI {
  let settings: ElectronSettings = structuredClone(DEFAULT_SETTINGS)
  let clipboard = ''
  const api: MockElectronAPI = {
    whenBackendReady: async () => {},
    getPlatform: async () => 'linux',
    getAppVersion: async () => '0.0.0-storybook',
    getTrayAvailable: async () => true,
    openFiles: async () => [],
    getFilePath: file => `/fixtures/${file.name}`,
    readSettings: async () => structuredClone(settings),
    writeSettings: async data => { settings = structuredClone(data) },
    setZoom: async () => {},
    setTheme: async () => {},
    writeClipboard: async text => { clipboard = text },
    saveExport: async () => ({ status: 'saved' }),
    saveAudioExport: async (_request, onWriting) => { onWriting?.(); return { status: 'saved' } },
    restartBackend: async () => {},
    showModelsFolder: async () => '',
    openLink: async address => /^(https?|mailto):/.test(address),
    openThirdPartyComponents: async () => {},
    canOpenPrivacySettings: async () => false,
    openPrivacySettings: async () => false,
    onWindowClosing: () => () => {},
    setWindowDimmed: () => {},
    takeWindowIntent: async () => null,
    onWindowIntent: () => () => {},
    addCalendarUrl: async () => ({ error: 'Calendars need the app' }),
    addCalendarFile: async () => ({ canceled: true }),
    replaceCalendarFile: async () => ({ canceled: true }),
    refreshCalendars: async () => {},
    removeCalendar: async () => ({}),
    getMicApps: async () => [],
    getNotificationRefusal: async () => null,
    onNotificationRefusal: () => () => {},
    clipboard: () => clipboard,
    ...changes,
  }
  // Ready at once, from the first render, unless a test makes it wait.
  if (!changes.whenBackendReady) markBackendReady(api)
  return api
}
