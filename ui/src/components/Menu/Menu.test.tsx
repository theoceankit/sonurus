import { act, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { notImplementedProps, NOT_IMPLEMENTED_TOAST } from '../../not-implemented'
import { OverlayProvider } from '../../OverlayProvider'
import { Button } from '../Button/Button'
import { dismissAllToasts } from '../Toast/toast-store'
import { ContextMenu, Menu, MenuAction, MenuDivider, MenuOption, MenuOptions, MenuSection, MenuSurface } from './Menu'
import css from './Menu.module.css?raw'

afterEach(() => act(() => dismissAllToasts()))

const actions = (onSelect = () => {}) => render(
  <OverlayProvider>
    <Menu trigger={<Button>Open</Button>}>
      <MenuAction onSelect={onSelect}>Rename</MenuAction>
      <MenuAction disabled onSelect={onSelect}>Merge</MenuAction>
      <MenuDivider />
      <MenuAction onSelect={onSelect} icon="copy">Copy</MenuAction>
    </Menu>
  </OverlayProvider>,
)
const trigger = () => screen.getByRole('button', { name: 'Open' })
const item = (name: string) => screen.getByRole('menuitem', { name })

test('Enter on the trigger opens the menu on the first item', async () => {
  actions()
  trigger().focus()
  await userEvent.keyboard('{Enter}')
  expect(document.activeElement).toBe(item('Rename'))
})

test('arrows move through the items and skip a disabled one', async () => {
  actions()
  trigger().focus()
  await userEvent.keyboard('{Enter}{ArrowDown}')
  expect(document.activeElement).toBe(item('Copy'))
  await userEvent.keyboard('{ArrowUp}')
  expect(document.activeElement).toBe(item('Rename'))
})

test('Enter selects and closes, and focus goes back to the trigger', async () => {
  const onSelect = vi.fn()
  actions(onSelect)
  trigger().focus()
  await userEvent.keyboard('{Enter}{Enter}')
  expect(onSelect).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('menu')).toBeNull()
  expect(document.activeElement).toBe(trigger())
})

test('Escape closes without selecting, and focus goes back to the trigger', async () => {
  const onSelect = vi.fn()
  actions(onSelect)
  trigger().focus()
  await userEvent.keyboard('{Enter}{Escape}')
  expect(onSelect).not.toHaveBeenCalled()
  expect(screen.queryByRole('menu')).toBeNull()
  expect(document.activeElement).toBe(trigger())
})

test('a click selects, a click on a disabled item does nothing', async () => {
  const onSelect = vi.fn()
  actions(onSelect)
  await userEvent.click(trigger())
  await userEvent.click(item('Merge'))
  expect(onSelect).not.toHaveBeenCalled()
  await userEvent.click(item('Copy'))
  expect(onSelect).toHaveBeenCalledTimes(1)
})

test('the divider separates and sections name their items', async () => {
  render(
    <OverlayProvider>
      <Menu trigger={<Button>Open</Button>} defaultOpen>
        <MenuSection title="In this recording"><MenuAction>Mark Ellis</MenuAction></MenuSection>
        <MenuDivider />
      </Menu>
    </OverlayProvider>,
  )
  expect(screen.getByRole('separator')).toBeTruthy()
  expect(screen.getByRole('group').textContent).toContain('In this recording')
})

test('options show the chosen one, and choosing reports the new one', async () => {
  const onValueChange = vi.fn()
  render(
    <OverlayProvider>
      <Menu trigger={<Button>Open</Button>} defaultOpen>
        <MenuOptions value="small" onValueChange={onValueChange}>
          <MenuOption value="small">Small</MenuOption>
          <MenuOption value="large">Large</MenuOption>
        </MenuOptions>
      </Menu>
    </OverlayProvider>,
  )
  const option = (name: string) => screen.getByRole('menuitemradio', { name })
  expect(option('Small').getAttribute('aria-checked')).toBe('true')
  expect(option('Large').getAttribute('aria-checked')).toBe('false')
  expect(option('Small').querySelector('svg')).toBeTruthy()
  expect(option('Large').querySelector('svg')).toBeNull()
  await userEvent.click(option('Large'))
  expect(onValueChange).toHaveBeenCalledWith('large')
})

test('a marked item only shows the toast and leaves the menu open', async () => {
  const onSelect = vi.fn()
  render(
    <OverlayProvider>
      <Menu trigger={<Button>Open</Button>} defaultOpen>
        <MenuAction onSelect={onSelect} {...notImplementedProps('segment.bookmark')}>Bookmark</MenuAction>
        <MenuAction>Copy</MenuAction>
      </Menu>
    </OverlayProvider>,
  )
  await userEvent.click(item('Bookmark'))
  item('Bookmark').focus()
  await userEvent.keyboard('{Enter}')
  expect(onSelect).not.toHaveBeenCalled()
  expect(screen.getByRole('menu')).toBeTruthy()
  expect(screen.getAllByText(NOT_IMPLEMENTED_TOAST).some(el => el.closest('li'))).toBe(true)
})

// Radix focuses the item under the pointer, and Chromium takes that focus for a
// keyboard one when nothing had focus before, so :focus-visible alone draws the ring.
test('the focus ring shows only after the keyboard', async () => {
  actions()
  await userEvent.click(trigger())
  const menu = screen.getByRole('menu')
  fireEvent.pointerMove(item('Copy'))
  expect(menu.dataset.input).toBe('pointer')
  expect(css).toMatch(/\.surface\[data-input='pointer'\] :focus-visible \{\s*outline: none;/)
  fireEvent.keyDown(item('Copy'), { key: 'ArrowUp' })
  expect(menu.dataset.input).toBeUndefined()
})

test('the surface stands alone', () => {
  render(<MenuSurface data-testid="surface">Content</MenuSurface>)
  expect(screen.getByTestId('surface').className).toContain('surface')
})

// ── Context menu ──────────────────────────────────────────────────────────────

const contextMenu = (onSelect = () => {}, onOpenChange = () => {}) => render(
  <OverlayProvider>
    <ContextMenu
      onOpenChange={onOpenChange}
      content={<>
        <MenuAction onSelect={onSelect}>Rename</MenuAction>
        <MenuDivider />
        <MenuAction onSelect={onSelect} {...notImplementedProps('segment.bookmark')}>Bookmark</MenuAction>
      </>}
    >
      <Button>Target</Button>
    </ContextMenu>
  </OverlayProvider>,
)
const target = () => screen.getByRole('button', { name: 'Target' })

test('a context menu opens on the contextmenu event of its target, not on a click', async () => {
  const onOpenChange = vi.fn()
  contextMenu(undefined, onOpenChange)
  await userEvent.click(target())
  expect(screen.queryByRole('menu')).toBeNull()
  fireEvent.contextMenu(target(), { clientX: 40, clientY: 20 })
  expect(screen.getByRole('menu')).toBeTruthy()
  expect(onOpenChange).toHaveBeenLastCalledWith(true)
  expect(screen.getByRole('separator')).toBeTruthy()
})

test('an item of a context menu selects and closes it', async () => {
  const onSelect = vi.fn()
  contextMenu(onSelect)
  fireEvent.contextMenu(target())
  await userEvent.click(item('Rename'))
  expect(onSelect).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('menu')).toBeNull()
})

test('a context menu takes the keyboard and Escape closes it', async () => {
  contextMenu()
  fireEvent.contextMenu(target())
  await userEvent.keyboard('{ArrowDown}')
  expect(document.activeElement).toBe(item('Rename'))
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('menu')).toBeNull()
})

test('a marked item of a context menu only shows the toast', async () => {
  const onSelect = vi.fn()
  contextMenu(onSelect)
  fireEvent.contextMenu(target())
  await userEvent.click(item('Bookmark'))
  expect(onSelect).not.toHaveBeenCalled()
  expect(screen.getByRole('menu')).toBeTruthy()
})

// ── A menu on its way out ─────────────────────────────────────────────────────

// Radix keeps a closed menu until its way out has played, and an item that comes out
// from under a pointer that did not move gets pointer events all the same. Played
// here: the menu animates, so it stays in the page closed until the end of the
// animation, which jsdom never plays.
function animatingMenus() {
  const real = window.getComputedStyle
  return vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
    const style = real(element, pseudo)
    if (!element.matches('[role="menu"]')) return style
    Object.defineProperty(style, 'animationName', { get: () => element.getAttribute('data-state') === 'closed' ? 'exit' : 'enter' })
    return style
  })
}

// Rename puts a field in the target's place, as the list of recordings does.
function Renaming({ kind }: { kind: 'menu' | 'context' }) {
  const [renaming, setRenaming] = useState(false)
  const items = <>
    <MenuAction onSelect={() => setRenaming(true)}>Rename</MenuAction>
    <MenuAction>Copy</MenuAction>
  </>
  const keepFocus = (event: Event) => { if (document.activeElement !== document.body) event.preventDefault() }
  return (
    <OverlayProvider>
      {renaming && <input aria-label="Title" ref={field => field?.focus()} />}
      {kind === 'menu'
        ? <Menu trigger={<Button>Open</Button>} onCloseAutoFocus={keepFocus}>{items}</Menu>
        : <ContextMenu content={items} onCloseAutoFocus={keepFocus}><Button>Target</Button></ContextMenu>}
    </OverlayProvider>
  )
}

for (const kind of ['menu', 'context'] as const) {
  test(`a ${kind === 'menu' ? 'menu' : 'context menu'} on its way out leaves the focus where its item put it`, async () => {
    const computed = animatingMenus()
    try {
      render(<Renaming kind={kind} />)
      if (kind === 'menu') await userEvent.click(trigger())
      else fireEvent.contextMenu(target())
      const menu = screen.getByRole('menu')
      const rename = item('Rename')
      fireEvent.pointerMove(rename, { pointerType: 'mouse' })
      expect(document.activeElement).toBe(rename)
      fireEvent.click(rename)
      const field = screen.getByRole('textbox', { name: 'Title' })
      expect(menu.getAttribute('data-state')).toBe('closed')
      expect(document.activeElement).toBe(field)
      // The menu shrinks out from under the pointer, and the pointer moves on.
      fireEvent.pointerLeave(rename, { pointerType: 'mouse' })
      expect(document.activeElement).toBe(field)
      fireEvent.pointerMove(item('Copy'), { pointerType: 'mouse' })
      expect(document.activeElement).toBe(field)
    } finally {
      computed.mockRestore()
    }
  })
}

test('an open menu still follows the pointer: the item under it has the focus, and the menu once it leaves', async () => {
  actions()
  await userEvent.click(trigger())
  fireEvent.pointerMove(item('Copy'), { pointerType: 'mouse' })
  expect(document.activeElement).toBe(item('Copy'))
  fireEvent.pointerLeave(item('Copy'), { pointerType: 'mouse' })
  expect(document.activeElement).toBe(screen.getByRole('menu'))
})
