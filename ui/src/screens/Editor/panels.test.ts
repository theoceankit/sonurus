import { expect, test } from 'vitest'
import { parseTokens } from '../../styles/tokens'
import css from '../../styles/tokens.css?raw'
import screenCss from './EditorScreen.module.css?raw'
import { BOTH_PANELS_MIN_WIDTH, CENTER_MIN_WIDTH, INITIAL_PANELS, INSPECTOR_MIN_WIDTH, inspectorMaxWidth, shownInspectorWidth, shownSidebarWidth, SIDEBAR_MIN_WIDTH, sidebarMaxWidth, togglePanel, visiblePanels } from './panels'

const WIDE = 1200
const NARROW = 900

const both = { sidebar: true, inspector: true }
const onlySidebar = { sidebar: true, inspector: false }
const onlyInspector = { sidebar: false, inspector: true }
const neither = { sidebar: false, inspector: false }

test('the boundary is two side panels, the gaps, the window padding and the smallest centre', () => {
  const scale = parseTokens(css).scale
  const px = (name: string) => parseInt(scale.find(t => t.name === name)!.value, 10)
  expect(BOTH_PANELS_MIN_WIDTH).toBe(px('--space-2') * 4 + px('--size-panel-side') * 2 + CENTER_MIN_WIDTH)
  expect(BOTH_PANELS_MIN_WIDTH).toBe(1112)
})

test('both panels fit from the boundary up', () => {
  expect(visiblePanels(INITIAL_PANELS, WIDE)).toEqual(both)
  expect(visiblePanels(INITIAL_PANELS, BOTH_PANELS_MIN_WIDTH)).toEqual(both)
})

test('below the boundary the inspector goes first', () => {
  expect(visiblePanels(INITIAL_PANELS, BOTH_PANELS_MIN_WIDTH - 1)).toEqual(onlySidebar)
  expect(visiblePanels(INITIAL_PANELS, NARROW)).toEqual(onlySidebar)
})

test('opening the inspector on a narrow window hides the sidebar, and back', () => {
  const inspector = togglePanel(INITIAL_PANELS, 'inspector', NARROW)
  expect(visiblePanels(inspector, NARROW)).toEqual(onlyInspector)
  const sidebar = togglePanel(inspector, 'sidebar', NARROW)
  expect(visiblePanels(sidebar, NARROW)).toEqual(onlySidebar)
})

test('closing a panel on a narrow window does not bring up the other one', () => {
  expect(visiblePanels(togglePanel(INITIAL_PANELS, 'sidebar', NARROW), NARROW)).toEqual(neither)
})

test('widening brings back what was hidden only for lack of room', () => {
  const inspector = togglePanel(INITIAL_PANELS, 'inspector', NARROW)
  expect(visiblePanels(inspector, WIDE)).toEqual(both)
})

test('widening does not bring back a panel the user closed', () => {
  const closed = togglePanel(INITIAL_PANELS, 'sidebar', NARROW)
  expect(visiblePanels(closed, WIDE)).toEqual(onlyInspector)
})

test('on a wide window each panel toggles by itself', () => {
  const closed = togglePanel(INITIAL_PANELS, 'inspector', WIDE)
  expect(visiblePanels(closed, WIDE)).toEqual(onlySidebar)
  expect(visiblePanels(togglePanel(closed, 'inspector', WIDE), WIDE)).toEqual(both)
})

test('the one panel left open on a wide window stays when the window narrows', () => {
  expect(visiblePanels(togglePanel(INITIAL_PANELS, 'sidebar', WIDE), NARROW)).toEqual(onlyInspector)
  expect(visiblePanels(togglePanel(INITIAL_PANELS, 'inspector', WIDE), NARROW)).toEqual(onlySidebar)
})

test('reopening on a wide window still gives way to the sidebar when it narrows', () => {
  const closed = togglePanel(INITIAL_PANELS, 'inspector', WIDE)
  expect(visiblePanels(togglePanel(closed, 'inspector', WIDE), NARROW)).toEqual(onlySidebar)
})

test('the right panel can grow until the centre is at its smallest', () => {
  expect(inspectorMaxWidth(1600, 300)).toBe(1600 - 24 - 308 - CENTER_MIN_WIDTH)
  expect(inspectorMaxWidth(1600, null)).toBe(1600 - 24 - CENTER_MIN_WIDTH)
})

test('at the boundary of two panels the right panel has only its smallest width', () => {
  expect(inspectorMaxWidth(BOTH_PANELS_MIN_WIDTH, 300)).toBe(INSPECTOR_MIN_WIDTH)
  expect(shownInspectorWidth(700, BOTH_PANELS_MIN_WIDTH, 300)).toBe(INSPECTOR_MIN_WIDTH)
})

test('the right panel is never narrower than its smallest width', () => {
  expect(shownInspectorWidth(100, 1600, 300)).toBe(INSPECTOR_MIN_WIDTH)
  expect(inspectorMaxWidth(700, null)).toBe(INSPECTOR_MIN_WIDTH)
})

test('with nothing usable saved the right panel has its smallest width', () => {
  expect(shownInspectorWidth(null, 1600, 300)).toBe(INSPECTOR_MIN_WIDTH)
  expect(shownInspectorWidth(Number.NaN, 1600, 300)).toBe(INSPECTOR_MIN_WIDTH)
  expect(shownInspectorWidth('wide' as unknown as number, 1600, 300)).toBe(INSPECTOR_MIN_WIDTH)
})

test('a narrower window shrinks the shown width and the saved one comes back', () => {
  expect(shownInspectorWidth(500, 1600, 300)).toBe(500)
  expect(shownInspectorWidth(500, 1200, 300)).toBe(388)
  expect(shownInspectorWidth(500, 1600, 300)).toBe(500)
})

test('a window not measured yet shows the saved width', () => {
  expect(shownInspectorWidth(500, Infinity, 300)).toBe(500)
})

// Opening or closing the sidebar can change the width the right panel may have: the
// panel has to go with its column, or it is cut off until the column gets there.
test('the width of the right panel moves with its column', () => {
  const column = screenCss.match(/\.panels\[data-moving\] \{\s*transition: grid-template-columns ([^;]+);/)![1]
  const panel = screenCss.match(/\.panels\[data-moving\] \.inspector \{([^}]*)\}/)?.[1]
  expect(panel).toContain(`width ${column}`)
})

test('a wider sidebar leaves the right panel less room', () => {
  expect(inspectorMaxWidth(1600, 400)).toBe(1600 - 24 - 408 - CENTER_MIN_WIDTH)
  expect(shownInspectorWidth(500, 1300, 400)).toBe(1300 - 24 - 408 - CENTER_MIN_WIDTH)
})

test('the sidebar can grow until the centre is at its smallest, with the right panel at its own', () => {
  expect(sidebarMaxWidth(1600, true)).toBe(1600 - 24 - 308 - CENTER_MIN_WIDTH)
  expect(sidebarMaxWidth(1600, false)).toBe(1600 - 24 - CENTER_MIN_WIDTH)
})

test('at the boundary of two panels the sidebar has only its smallest width', () => {
  expect(SIDEBAR_MIN_WIDTH).toBe(300)
  expect(sidebarMaxWidth(BOTH_PANELS_MIN_WIDTH, true)).toBe(SIDEBAR_MIN_WIDTH)
  expect(shownSidebarWidth(700, BOTH_PANELS_MIN_WIDTH, true)).toBe(SIDEBAR_MIN_WIDTH)
})

test('the sidebar is never narrower than its smallest width', () => {
  expect(shownSidebarWidth(100, 1600, true)).toBe(SIDEBAR_MIN_WIDTH)
  expect(sidebarMaxWidth(700, false)).toBe(SIDEBAR_MIN_WIDTH)
})

test('with nothing usable saved the sidebar has its smallest width', () => {
  expect(shownSidebarWidth(null, 1600, true)).toBe(SIDEBAR_MIN_WIDTH)
  expect(shownSidebarWidth(Number.NaN, 1600, true)).toBe(SIDEBAR_MIN_WIDTH)
  expect(shownSidebarWidth('wide' as unknown as number, 1600, true)).toBe(SIDEBAR_MIN_WIDTH)
})

test('a narrower window shrinks the sidebar shown and the saved width comes back', () => {
  expect(shownSidebarWidth(420.4, 1600, true)).toBe(420)
  expect(shownSidebarWidth(420, 1200, true)).toBe(388)
  expect(shownSidebarWidth(420, 1600, true)).toBe(420)
  expect(shownSidebarWidth(420, Infinity, true)).toBe(420)
})

// The right panel gives way first: down to its smallest width, and only then the sidebar.
test('as the window narrows the right panel gives way before the sidebar', () => {
  const at = (width: number) => {
    const sidebar = shownSidebarWidth(420, width, true)
    return [sidebar, shownInspectorWidth(500, width, sidebar)]
  }
  expect(at(1600)).toEqual([420, 500])
  expect(at(1400)).toEqual([420, 1400 - 24 - 428 - CENTER_MIN_WIDTH])
  expect(at(1232)).toEqual([420, 300])
  expect(at(1200)).toEqual([388, 300])
  expect(at(BOTH_PANELS_MIN_WIDTH)).toEqual([300, 300])
})

test('the width of the sidebar moves with its column', () => {
  const column = screenCss.match(/\.panels\[data-moving\] \{\s*transition: grid-template-columns ([^;]+);/)![1]
  const panel = screenCss.match(/\.panels\[data-moving\] \.sidebar \{([^}]*)\}/)?.[1]
  expect(panel).toContain(`width ${column}`)
})
