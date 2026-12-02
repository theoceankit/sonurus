import { expect, test } from 'vitest'
import css from './SearchPanel.module.css?raw'

// The panel lies over the title bar, which drags the window, and is wider than the
// field there: its far ends, the clear button among them, must take the pointer.
test('the panel is not for dragging the window', () => {
  const rule = css.slice(css.indexOf('.searchPanel {'), css.indexOf('}', css.indexOf('.searchPanel {')))
  expect(rule).toContain('-webkit-app-region: no-drag')
})
