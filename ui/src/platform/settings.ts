import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { firstDayOfWeek, type Weekday } from '../components/Calendar/calendar-days'
import type { ElectronAPI, ElectronSettings, FirstDayOfWeek } from './electron-api'

// Electron's settings file (settings.json in userData). writeSettings writes it whole,
// so every change here goes through one queue: each write reads the file again and
// puts the change on top, and a change made elsewhere in the meantime stays.

// The same values as DEFAULT_SETTINGS in electron/main.js; a build test keeps them so.
export const DEFAULT_SETTINGS: ElectronSettings = {
  scale: 100,
  transcribeLang: 'auto',
  transcribeModel: null,
  transcribeModelHistory: [],
  exportTranscript: true,
  exportTimestamps: true,
  exportSpeakers: true,
  exportSpeakerLabel: 'name',
  exportNotes: false,
  exportHighlights: true,
  recordingAudioSource: 'both',
  recordingMicDevice: null,
  recordingSystemDevice: null,
  recentTranscriptIds: [],
  theme: 'system',
  closeToTray: true,
  notifications: true,
  notifyTranscriptions: true,
  promptStart: true,
  promptStartApps: 'any',
  promptStartSelected: [],
  promptEnd: 'suggest',
  inspectorWidth: null,
  sidebarWidth: null,
  notesInCentre: false,
  liveTranscription: false,
  liveTranscriptionModel: 'base',
  firstDayOfWeek: 'auto',
  collapsedSections: [],
}

export type SettingsStore = {
  // What the app knows of the settings: null until the file has been read once.
  current(): ElectronSettings | null
  // The settings, read from the file the first time.
  read(): Promise<ElectronSettings>
  // Shown at once, written after the writes before it.
  patch(change: Partial<ElectronSettings>): Promise<void>
  subscribe(listener: () => void): () => void
}

// Without a bridge (Storybook without one, tests) nothing is written: the settings
// start from the defaults and are kept in memory.
export function createSettingsStore(bridge: ElectronAPI | undefined): SettingsStore {
  let settings: ElectronSettings | null = bridge ? null : structuredClone(DEFAULT_SETTINGS)
  // What was patched before the file was read, to put on top of it.
  let early: Partial<ElectronSettings> = {}
  let reading: Promise<ElectronSettings> | null = null
  let writes: Promise<void> = Promise.resolve()
  const listeners = new Set<() => void>()
  const notify = () => listeners.forEach(listener => listener())

  const read = () => {
    if (settings) return Promise.resolve(settings)
    reading ??= (bridge?.readSettings() ?? Promise.resolve(DEFAULT_SETTINGS))
      .catch(() => DEFAULT_SETTINGS)
      .then(file => {
        settings ??= { ...DEFAULT_SETTINGS, ...file, ...early }
        notify()
        return settings
      })
    return reading
  }

  return {
    current: () => settings,
    read,
    patch: change => {
      if (settings) settings = { ...settings, ...change }
      else early = { ...early, ...change }
      notify()
      if (!bridge) return Promise.resolve()
      writes = writes
        .then(() => bridge.readSettings())
        .then(file => bridge.writeSettings({ ...DEFAULT_SETTINGS, ...file, ...change }))
        .catch(() => {})
      return writes
    },
    subscribe: listener => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

const bridge = (): ElectronAPI | undefined => (typeof window === 'undefined' ? undefined : window.electronAPI)

// One store per bridge: the app has one, each story and test that stubs one its own.
const stores = new WeakMap<ElectronAPI, SettingsStore>()
let memory = createSettingsStore(undefined)

export function settingsStore(): SettingsStore {
  const api = bridge()
  if (!api) return memory
  let store = stores.get(api)
  if (!store) stores.set(api, store = createSettingsStore(api))
  return store
}

// Tests without a bridge each start from the defaults.
export function resetMemorySettings() {
  memory = createSettingsStore(undefined)
}

// The settings, re-rendering on every change; null until they have been read.
export function useSettings(): ElectronSettings | null {
  const store = settingsStore()
  const settings = useSyncExternalStore(store.subscribe, store.current)
  useEffect(() => { void store.read() }, [store])
  return settings
}

// The width the user gave the left panel; null until they do. Only a change of it renders.
export function useSavedSidebarWidth(): number | null {
  const store = settingsStore()
  const width = useSyncExternalStore(store.subscribe, () => store.current()?.sidebarWidth ?? null)
  useEffect(() => { void store.read() }, [store])
  return width
}

// The width the user gave the right panel; null until they do. Only a change of it renders.
export function useSavedInspectorWidth(): number | null {
  const store = settingsStore()
  const width = useSyncExternalStore(store.subscribe, () => store.current()?.inspectorWidth ?? null)
  useEffect(() => { void store.read() }, [store])
  return width
}

// Whether the note is in the centre and the transcript in the right panel. Only a change of it renders.
export function useNotesInCentre(): boolean {
  const store = settingsStore()
  const inCentre = useSyncExternalStore(store.subscribe, () => store.current()?.notesInCentre ?? false)
  useEffect(() => { void store.read() }, [store])
  return inCentre
}

// The titles of the folded sections in what the file holds; anything else counts as none.
export function savedCollapsed(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((title): title is string => typeof title === 'string') : []
}

// The sections of the sidebar folded by the user. Only a change of them renders.
export function useCollapsedSections(): string[] {
  const store = settingsStore()
  const from = useSyncExternalStore(store.subscribe, () => store.current()?.collapsedSections)
  useEffect(() => { void store.read() }, [store])
  return useMemo(() => savedCollapsed(from), [from])
}

const CHOSEN_DAYS: Record<Exclude<FirstDayOfWeek, 'auto'>, Weekday> = { monday: 1, sunday: 0, saturday: 6 }

// The first day of the week of the setting: a chosen day, or the one of the locale for
// 'auto' and for a value the app does not know.
export function resolveFirstDay(setting: FirstDayOfWeek, locale?: string): Weekday {
  return Object.hasOwn(CHOSEN_DAYS, setting) ? CHOSEN_DAYS[setting as keyof typeof CHOSEN_DAYS] : firstDayOfWeek(locale)
}

// The first day of the week for the sidebar and the calendars. Only a change of it renders.
export function useFirstDayOfWeek(): Weekday {
  const store = settingsStore()
  const setting = useSyncExternalStore(store.subscribe, () => store.current()?.firstDayOfWeek ?? DEFAULT_SETTINGS.firstDayOfWeek)
  useEffect(() => { void store.read() }, [store])
  return resolveFirstDay(setting)
}

// The saved interface scale applies from the start.
export async function applySavedScale() {
  const settings = await settingsStore().read()
  await bridge()?.setZoom(settings.scale / 100).catch(() => {})
}
