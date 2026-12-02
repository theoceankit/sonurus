import { describe, expect, it } from 'vitest'
import { isSearchShortcut, type ShortcutKey } from './search-keys'

const key = (over: Partial<ShortcutKey>): ShortcutKey => ({
  code: 'KeyK', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, isComposing: false, repeat: false, ...over,
})

describe('the search shortcut', () => {
  it('is Ctrl K on Linux and Windows, ⌘K on macOS', () => {
    expect(isSearchShortcut(key({ ctrlKey: true }), 'other')).toBe(true)
    expect(isSearchShortcut(key({ metaKey: true }), 'mac')).toBe(true)
    expect(isSearchShortcut(key({ metaKey: true }), 'other')).toBe(false)
    expect(isSearchShortcut(key({ ctrlKey: true }), 'mac')).toBe(false)
  })

  it('goes by the key\'s place, whatever the layout', () => {
    expect(isSearchShortcut(key({ ctrlKey: true, code: 'KeyK' }), 'other')).toBe(true)
    expect(isSearchShortcut(key({ ctrlKey: true, code: 'KeyL' }), 'other')).toBe(false)
  })

  it('is not with another modifier, while composing or held down', () => {
    expect(isSearchShortcut(key({ ctrlKey: true, shiftKey: true }), 'other')).toBe(false)
    expect(isSearchShortcut(key({ ctrlKey: true, altKey: true }), 'other')).toBe(false)
    expect(isSearchShortcut(key({ ctrlKey: true, isComposing: true }), 'other')).toBe(false)
    expect(isSearchShortcut(key({ ctrlKey: true, repeat: true }), 'other')).toBe(false)
    expect(isSearchShortcut(key({}), 'other')).toBe(false)
  })
})
