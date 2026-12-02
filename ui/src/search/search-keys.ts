import { useEffect, useRef } from 'react'
import { openModalCount } from '../components/Modal/open-modals'
import { currentOs, type Os } from '../platform/os'

export type ShortcutKey = Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey' | 'isComposing' | 'repeat'>

// Ctrl K on Linux and Windows, ⌘K on macOS, by the key's place, so the layout does
// not matter: on a Russian layout the same key is Л.
export function isSearchShortcut(key: ShortcutKey, os: Os): boolean {
  if (key.isComposing || key.repeat || key.code !== 'KeyK' || key.altKey || key.shiftKey) return false
  return os === 'mac' ? key.metaKey && !key.ctrlKey : key.ctrlKey && !key.metaKey
}

// The shortcut to the search from anywhere in the main window, a text field included:
// heard on the window on the way down, so nothing that has the focus keeps it. Not
// while a modal window is open: the search would open under it.
export function useSearchShortcut(onSearch: () => void) {
  const handler = useRef(onSearch)
  handler.current = onSearch
  useEffect(() => {
    const os = currentOs()
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isSearchShortcut(event, os) || openModalCount() > 0) return
      event.preventDefault()
      event.stopPropagation()
      handler.current()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [])
}
