import { render, screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import css from './SearchPanel.module.css?raw'
import { SearchPanel, type SearchPanelState } from './SearchPanel'
import { RECORDINGS, SPEAKERS, SUGGESTIONS } from './search-stories-data'

function rule(selector: string) {
  const start = css.indexOf(`${selector} {`)
  expect(start).toBeGreaterThanOrEqual(0)
  return css.slice(start, css.indexOf('}', start))
}

function renderPanel(state: SearchPanelState, { speakerFilter = null as (typeof SPEAKERS)[number] | null } = {}) {
  return render(
    <SearchPanel
      field={<input aria-label="Search transcripts" />}
      state={state}
      query="launch"
      speakers={SPEAKERS}
      suggestions={SUGGESTIONS}
      speakerFilter={speakerFilter}
      dateFilter={null}
      firstDay={1}
      onSpeakerFilter={() => {}}
      onDateFilter={() => {}}
      listId="results"
    />,
  )
}

// The panel lies over the title bar, which drags the window, and is wider than the
// field there: its far ends, the clear button among them, must take the pointer.
test('the panel is not for dragging the window', () => {
  expect(rule('.searchPanel')).toContain('-webkit-app-region: no-drag')
})

// One line, under the field: the list starts right under the filters.
test.each<[string, SearchPanelState]>([
  ['the hint', { status: 'hint' }],
  ['results', { status: 'results', recordings: RECORDINGS, more: 'none' }],
])('only the field has a line under it, with %s', (_, state) => {
  const { container } = renderPanel(state)
  expect(container.querySelectorAll('.divider')).toHaveLength(1)
  expect(container.querySelector('.field')?.nextElementSibling?.classList.contains('divider')).toBe(true)
})

// The chips stand in the middle between the line over them and the list under
// them: the row keeps the same padding above as below, the field over it or not.
test('the filters have as much room above as below', () => {
  expect(css).not.toMatch(/\.filters\s*\{[^}]*padding-(top|block-start)/)
  expect(css).not.toMatch(/\s\.filters\s*\{/)
})

test('the hint and Searching… read as a hint: centred, plain, quiet, not for selecting', () => {
  renderPanel({ status: 'hint' })
  expect(screen.getByText('Search transcripts, titles and notes').classList.contains('hint')).toBe(true)
  renderPanel({ status: 'loading' })
  expect(screen.getByText('Searching…').classList.contains('hint')).toBe(true)
  const hint = rule('.hint')
  expect(hint).toContain('align-self: center')
  expect(hint).toContain('text-align: center')
  expect(hint).toContain('font: var(--font-body);')
  expect(hint).toContain('color: var(--color-text-secondary)')
  expect(hint).toContain('user-select: none')
})

test('nothing found stands in the middle, Clear filters under it, the words still strong', () => {
  renderPanel({ status: 'empty' }, { speakerFilter: SPEAKERS[0] })
  const words = screen.getByText('No matches for "launch"')
  expect(words.classList.contains('lead')).toBe(true)
  const message = words.parentElement!
  expect(message.classList.contains('centred')).toBe(true)
  expect(message.contains(screen.getByRole('button', { name: 'Clear filters' }))).toBe(true)
  const centred = rule('.centred')
  expect(centred).toContain('align-items: center')
  expect(centred).toContain('text-align: center')
})

test('a failure keeps its words on the left', () => {
  renderPanel({ status: 'failed' })
  expect(screen.getByText('Could not search').parentElement!.classList.contains('centred')).toBe(false)
})
