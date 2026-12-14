import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'
import { useBackendReady } from './backend-ready'
import { createMockElectronAPI } from './electron-api-mock'

afterEach(() => { delete (window as Partial<Window>).electronAPI })

test('without Electron (the browser, Storybook) the backend is ready at once', () => {
  const { result } = renderHook(() => useBackendReady())
  expect(result.current).toBe(true)
})

test('in Electron, ready once the main process says so', async () => {
  let ready!: () => void
  window.electronAPI = createMockElectronAPI({ whenBackendReady: () => new Promise<void>(resolve => { ready = resolve }) })
  const { result } = renderHook(() => useBackendReady())
  expect(result.current).toBe(false)
  await act(async () => ready())
  expect(result.current).toBe(true)
})

test('the stand-in bridge of Storybook and tests is ready from the first render', () => {
  window.electronAPI = createMockElectronAPI()
  const { result } = renderHook(() => useBackendReady())
  expect(result.current).toBe(true)
})

test('a page mounted again after the signal does not wait for it a second time', async () => {
  window.electronAPI = createMockElectronAPI({ whenBackendReady: async () => {} })
  const first = renderHook(() => useBackendReady())
  expect(first.result.current).toBe(false)
  await act(async () => {})
  expect(first.result.current).toBe(true)
  first.unmount()
  const second = renderHook(() => useBackendReady())
  expect(second.result.current).toBe(true)
})

test('never ready while the main process does not answer', async () => {
  window.electronAPI = createMockElectronAPI({ whenBackendReady: () => new Promise<void>(() => {}) })
  const { result } = renderHook(() => useBackendReady())
  await act(async () => {})
  expect(result.current).toBe(false)
})
