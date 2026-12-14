const { contextBridge, ipcRenderer, webUtils } = require('electron')

// What the page may ask of the main process (docs/ui/electron/overview.md → IPC bridge).
// The backend's REST and WebSocket API needs no bridge: the page reaches it directly,
// once whenBackendReady() has resolved.
contextBridge.exposeInMainWorld('electronAPI', {
  whenBackendReady: () => ipcRenderer.invoke('backend-ready'),
  getPlatform:     () => ipcRenderer.invoke('get-platform'),
  getAppVersion:   () => ipcRenderer.invoke('get-app-version'),
  getTrayAvailable: () => ipcRenderer.invoke('get-tray-available'),
  openFiles:       () => ipcRenderer.invoke('open-files'),
  getFilePath:     (file) => webUtils.getPathForFile(file),
  readSettings:    () => ipcRenderer.invoke('read-settings'),
  writeSettings:   (data) => ipcRenderer.invoke('write-settings', data),
  setZoom:         (factor) => ipcRenderer.invoke('set-zoom', factor),
  setTheme:        (source) => ipcRenderer.invoke('set-theme', source),
  writeClipboard:  (text) => ipcRenderer.invoke('write-clipboard', text),
  saveExport:      (request) => ipcRenderer.invoke('save-export', request),
  saveAudioExport: async (request, onWriting) => {
    const listener = () => onWriting?.()
    ipcRenderer.on('audio-export-writing', listener)
    try { return await ipcRenderer.invoke('save-audio-export', request) } finally { ipcRenderer.removeListener('audio-export-writing', listener) }
  },
  restartBackend:  () => ipcRenderer.invoke('restart-backend'),
  showModelsFolder: () => ipcRenderer.invoke('show-models-folder'),
  openLink:        (address) => ipcRenderer.invoke('open-link', address),
  openThirdPartyComponents: () => ipcRenderer.invoke('open-third-party-components'),
  canOpenPrivacySettings: (kind) => ipcRenderer.invoke('can-open-privacy-settings', kind),
  openPrivacySettings: (kind) => ipcRenderer.invoke('open-privacy-settings', kind),
  onWindowClosing: (callback) => {
    const listener = async (_event, id) => {
      try { await callback() } finally { ipcRenderer.send('window-closing-done', id) }
    }
    ipcRenderer.on('window-closing', listener)
    return () => ipcRenderer.removeListener('window-closing', listener)
  },
  setWindowDimmed: (dimmed, startedAt) => ipcRenderer.send('window-dimmed', dimmed, startedAt),
  takeWindowIntent: () => ipcRenderer.invoke('take-window-intent'),
  onWindowIntent:  (callback) => {
    const listener = () => callback()
    ipcRenderer.on('window-intent', listener)
    return () => ipcRenderer.removeListener('window-intent', listener)
  },
  // Calendars: main keeps their addresses and fetches them (electron/calendars.js).
  // Each answers { calendar } or { error }; a file dialog closed answers { canceled }.
  addCalendarUrl:  (address, name) => ipcRenderer.invoke('calendar-add-url', address, name),
  addCalendarFile: () => ipcRenderer.invoke('calendar-add-file'),
  replaceCalendarFile: (id) => ipcRenderer.invoke('calendar-replace-file', id),
  refreshCalendars: (id) => ipcRenderer.invoke('calendar-refresh', id),
  removeCalendar:  (id) => ipcRenderer.invoke('calendar-remove', id),
  getMicApps:      () => ipcRenderer.invoke('get-mic-apps'),
  getNotificationRefusal: () => ipcRenderer.invoke('get-notification-refusal'),
  onNotificationRefusal: (callback) => {
    const listener = () => callback()
    ipcRenderer.on('notification-refusal', listener)
    return () => ipcRenderer.removeListener('notification-refusal', listener)
  },
})
