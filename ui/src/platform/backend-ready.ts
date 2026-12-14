import { useEffect, useState } from 'react'
import type { ElectronAPI } from './electron-api'

// The bridges whose backend has answered: a page mounted again after the signal, as in
// StrictMode, does not show the start again.
const answered = new WeakSet<ElectronAPI>()

// A bridge whose backend is there from the start, as the stand-in of Storybook and tests.
export function markBackendReady(bridge: ElectronAPI) {
  answered.add(bridge)
}

// Whether the screens may reach the backend. In Electron the window opens while the
// backend still starts, and the main process says when it answers
// (electron/startup.js); before that the app shows "Starting…" and makes no request.
// Without Electron (the browser, Storybook, fixtures) it is ready at once.
export function useBackendReady(): boolean {
  const bridge = typeof window === 'undefined' ? undefined : window.electronAPI
  const [ready, setReady] = useState(() => !bridge?.whenBackendReady || answered.has(bridge))
  useEffect(() => {
    if (ready || !bridge?.whenBackendReady) return
    let current = true
    bridge.whenBackendReady().then(() => {
      answered.add(bridge)
      if (current) setReady(true)
    }).catch(() => {})
    return () => { current = false }
  }, [bridge, ready])
  return ready
}
