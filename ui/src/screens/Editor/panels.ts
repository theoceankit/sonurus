export type Panel = 'sidebar' | 'inspector'

export interface PanelsState {
  sidebar: boolean
  inspector: boolean
  // Which one stays when only one fits.
  narrowKeeps: Panel
}

export const INITIAL_PANELS: PanelsState = { sidebar: true, inspector: true, narrowKeeps: 'sidebar' }

export const CENTER_MIN_WIDTH = 480
// Window padding and two gaps at 8, two side panels at 300, the smallest centre.
export const BOTH_PANELS_MIN_WIDTH = 1112

// The window padding and the gap of one side panel.
const PANEL_CHROME = 24
const GAP = 8
export const INSPECTOR_MIN_WIDTH = 300
export const SIDEBAR_MIN_WIDTH = 300

const shown = (saved: number | null, min: number, max: number) => {
  if (typeof saved !== 'number' || !Number.isFinite(saved)) return min
  return Math.max(min, Math.min(Math.round(saved), max))
}

// The widest the sidebar can be with the centre at its smallest and the right panel at
// its own: the right panel gives way first.
export function sidebarMaxWidth(width: number, inspectorVisible: boolean) {
  const max = width - PANEL_CHROME - (inspectorVisible ? INSPECTOR_MIN_WIDTH + GAP : 0) - CENTER_MIN_WIDTH
  return Math.max(SIDEBAR_MIN_WIDTH, max)
}

// The width shown for the saved one. A narrower window changes only this, so the panel
// is back at the saved width when the window widens again.
export function shownSidebarWidth(saved: number | null, width: number, inspectorVisible: boolean) {
  return shown(saved, SIDEBAR_MIN_WIDTH, sidebarMaxWidth(width, inspectorVisible))
}

// The widest the right panel can be with the centre at its smallest, beside the sidebar
// at the width it is shown at, or null when it is hidden.
export function inspectorMaxWidth(width: number, sidebarWidth: number | null) {
  const max = width - PANEL_CHROME - (sidebarWidth === null ? 0 : sidebarWidth + GAP) - CENTER_MIN_WIDTH
  return Math.max(INSPECTOR_MIN_WIDTH, max)
}

// As for the sidebar: the saved width, as far as the window lets it be.
export function shownInspectorWidth(saved: number | null, width: number, sidebarWidth: number | null) {
  return shown(saved, INSPECTOR_MIN_WIDTH, inspectorMaxWidth(width, sidebarWidth))
}

const bothFit = (width: number) => width >= BOTH_PANELS_MIN_WIDTH

export function visiblePanels(state: PanelsState, width: number): Record<Panel, boolean> {
  if (bothFit(width)) return { sidebar: state.sidebar, inspector: state.inspector }
  return {
    sidebar: state.sidebar && state.narrowKeeps === 'sidebar',
    inspector: state.inspector && state.narrowKeeps === 'inspector',
  }
}

// A panel hidden for lack of room counts as closed for its button: pressing it
// opens that panel and the other one gives way.
export function togglePanel(state: PanelsState, panel: Panel, width: number): PanelsState {
  const next = { ...state, [panel]: !visiblePanels(state, width)[panel] }
  if (bothFit(width)) return { ...next, narrowKeeps: next.sidebar ? 'sidebar' : 'inspector' }
  return next[panel] ? { ...next, narrowKeeps: panel } : next
}
