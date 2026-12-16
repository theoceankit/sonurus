import { describe, expect, test, vi } from 'vitest'
import { createMockElectronAPI } from './electron-api-mock'
import { applySavedScale, createSettingsStore, DEFAULT_SETTINGS, resolveFirstDay, savedCollapsed, settingsStore } from './settings'

test('reads the file once and keeps what it holds', async () => {
  const bridge = createMockElectronAPI()
  await bridge.writeSettings({ ...DEFAULT_SETTINGS, scale: 125 })
  const read = vi.spyOn(bridge, 'readSettings')
  const store = createSettingsStore(bridge)
  expect(store.current()).toBeNull()
  expect((await store.read()).scale).toBe(125)
  await store.read()
  expect(read).toHaveBeenCalledTimes(1)
  expect(store.current()?.scale).toBe(125)
})

test('a file without a setting gets its default', async () => {
  const bridge = createMockElectronAPI({ readSettings: async () => ({ scale: 90 }) as never })
  expect(await createSettingsStore(bridge).read()).toEqual({ ...DEFAULT_SETTINGS, scale: 90 })
})

test('a file written by an older version, with settings no longer used, is read and written as usual', async () => {
  const old = { ...DEFAULT_SETTINGS, scale: 110, recordingUseMic: false, recordingDiarize: true, recordingSaveAudio: false }
  const bridge = createMockElectronAPI()
  await bridge.writeSettings(old as never)
  const store = createSettingsStore(bridge)
  expect(await store.read()).toMatchObject({ ...DEFAULT_SETTINGS, scale: 110 })
  await store.patch({ scale: 120 })
  expect(await bridge.readSettings()).toMatchObject({ ...DEFAULT_SETTINGS, scale: 120 })
})

test('a file that cannot be read gives the defaults', async () => {
  const bridge = createMockElectronAPI({ readSettings: async () => { throw new Error('broken') } })
  expect(await createSettingsStore(bridge).read()).toEqual(DEFAULT_SETTINGS)
})

test('a change shows at once and goes on top of the file as it is then', async () => {
  const bridge = createMockElectronAPI()
  const store = createSettingsStore(bridge)
  await store.read()
  // Written by another window in the meantime.
  await bridge.writeSettings({ ...DEFAULT_SETTINGS, theme: 'dark' })
  const listener = vi.fn()
  store.subscribe(listener)
  const written = store.patch({ scale: 150 })
  expect(store.current()?.scale).toBe(150)
  expect(listener).toHaveBeenCalled()
  await written
  expect(await bridge.readSettings()).toMatchObject({ scale: 150, theme: 'dark' })
})

test('changes are written one after another, none lost', async () => {
  const bridge = createMockElectronAPI()
  const store = createSettingsStore(bridge)
  await store.read()
  void store.patch({ scale: 75 })
  void store.patch({ transcribeLang: 'de' })
  await store.patch({ recentTranscriptIds: [3, 1] })
  expect(await bridge.readSettings()).toMatchObject({ scale: 75, transcribeLang: 'de', recentTranscriptIds: [3, 1] })
})

test('a change made before the file was read stays on top of it', async () => {
  const bridge = createMockElectronAPI()
  await bridge.writeSettings({ ...DEFAULT_SETTINGS, scale: 125, transcribeLang: 'fr' })
  const store = createSettingsStore(bridge)
  const written = store.patch({ transcribeLang: 'de' })
  expect((await store.read())).toMatchObject({ scale: 125, transcribeLang: 'de' })
  await written
  expect(await bridge.readSettings()).toMatchObject({ scale: 125, transcribeLang: 'de' })
})

test('without Electron the settings are the defaults, kept in memory', async () => {
  const store = createSettingsStore(undefined)
  expect(store.current()).toEqual(DEFAULT_SETTINGS)
  await store.patch({ scale: 80 })
  expect((await store.read()).scale).toBe(80)
})

test('one store per bridge', () => {
  const bridge = createMockElectronAPI()
  vi.stubGlobal('electronAPI', bridge)
  const first = settingsStore()
  expect(settingsStore()).toBe(first)
  vi.stubGlobal('electronAPI', createMockElectronAPI())
  expect(settingsStore()).not.toBe(first)
  vi.unstubAllGlobals()
})

test('the saved scale is applied on start', async () => {
  const setZoom = vi.fn(async () => {})
  const bridge = createMockElectronAPI({ setZoom })
  await bridge.writeSettings({ ...DEFAULT_SETTINGS, scale: 150 })
  vi.stubGlobal('electronAPI', bridge)
  await applySavedScale()
  expect(setZoom).toHaveBeenCalledWith(1.5)
  vi.unstubAllGlobals()
})

describe('the first day of the week', () => {
  test('is automatic at first', () => {
    expect(DEFAULT_SETTINGS.firstDayOfWeek).toBe('auto')
  })

  test('automatic follows the locale, Monday when it does not say', () => {
    expect(resolveFirstDay('auto', 'en-US')).toBe(0)
    expect(resolveFirstDay('auto', 'en-GB')).toBe(1)
    expect(resolveFirstDay('auto', 'ru-RU')).toBe(1)
    expect(resolveFirstDay('auto', 'not a locale')).toBe(1)
  })

  test('a chosen day wins over the locale', () => {
    expect(resolveFirstDay('monday', 'en-US')).toBe(1)
    expect(resolveFirstDay('sunday', 'en-GB')).toBe(0)
    expect(resolveFirstDay('saturday', 'en-GB')).toBe(6)
  })

  test('a value the app does not know is automatic', () => {
    expect(resolveFirstDay('friday' as never, 'en-US')).toBe(0)
    expect(resolveFirstDay(undefined as never, 'en-GB')).toBe(1)
  })
})

describe('the folded sections of the sidebar', () => {
  test('none at first', () => {
    expect(DEFAULT_SETTINGS.collapsedSections).toEqual([])
  })

  test('only titles are kept from what the file holds', () => {
    expect(savedCollapsed(['Earlier', 'Pinned'])).toEqual(['Earlier', 'Pinned'])
    expect(savedCollapsed(['Earlier', 3, null])).toEqual(['Earlier'])
    expect(savedCollapsed('Earlier')).toEqual([])
    expect(savedCollapsed(undefined)).toEqual([])
  })
})
