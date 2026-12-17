import { render as renderBare, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactElement } from 'react'
import { describe, expect, test, vi } from 'vitest'
import { OverlayProvider } from '../../OverlayProvider'
import css from './SearchPanel.module.css?raw'
import { SearchPanel, type PanelRecording, type SearchPanelState, type SearchSort } from './SearchPanel'
import { BARE_RECORDINGS, RECORDINGS, SPEAKERS, SUGGESTIONS } from './search-stories-data'

// Names cut to fit show in tooltips, which need the provider of the app.
const render = (ui: ReactElement) => renderBare(ui, { wrapper: OverlayProvider })

function rule(selector: string) {
  const start = css.indexOf(`${selector} {`)
  expect(start).toBeGreaterThanOrEqual(0)
  return css.slice(start, css.indexOf('}', start))
}

function renderPanel(state: SearchPanelState, {
  speakerFilter = null as (typeof SPEAKERS)[number] | null, sort = 'relevance' as SearchSort, onSort = () => {},
  byFilters = false, query = 'launch', activeHit = null as string | null, onOpenRecording = (() => {}) as (recording: PanelRecording) => void,
} = {}) {
  return render(
    <SearchPanel
      field={<input aria-label="Search transcripts" />}
      state={state}
      query={query}
      byFilters={byFilters}
      activeHit={activeHit}
      onOpenRecording={onOpenRecording}
      speakers={SPEAKERS}
      suggestions={SUGGESTIONS}
      speakerFilter={speakerFilter}
      dateFilter={null}
      firstDay={1}
      onSpeakerFilter={() => {}}
      onDateFilter={() => {}}
      sort={sort}
      onSort={onSort}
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
  expect(screen.getByText('Search transcripts, titles and notes', { exact: false }).classList.contains('hint')).toBe(true)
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

test('the order is at the end of the filters: Relevant or Newest, picked from its menu', async () => {
  const onSort = vi.fn()
  renderPanel({ status: 'results', recordings: RECORDINGS, more: 'none' }, { onSort })
  const order = screen.getByRole('button', { name: 'Sort: Relevant' })
  expect(order.textContent).toBe('Relevant')
  expect(order.closest('.filters')?.lastElementChild?.contains(order)).toBe(true)
  await userEvent.click(order)
  expect(screen.getByRole('menuitemradio', { name: 'Relevant' }).getAttribute('aria-checked')).toBe('true')
  await userEvent.click(screen.getByRole('menuitemradio', { name: 'Newest' }))
  expect(onSort).toHaveBeenCalledWith('newest')
})

test('newest first shows as Newest', () => {
  renderPanel({ status: 'hint' }, { sort: 'newest' })
  expect(screen.getByRole('button', { name: 'Sort: Newest' }).textContent).toBe('Newest')
})

test('Clear filters leaves the order as it is', async () => {
  const onSort = vi.fn()
  renderPanel({ status: 'empty' }, { speakerFilter: SPEAKERS[0], sort: 'newest', onSort })
  await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
  expect(onSort).not.toHaveBeenCalled()
})

test('a failure keeps its words on the left', () => {
  renderPanel({ status: 'failed' })
  expect(screen.getByText('Could not search').parentElement!.classList.contains('centred')).toBe(false)
})

describe('without words', () => {
  test('a recording is an option of its own, opened by a click, with no count of matches', async () => {
    const onOpenRecording = vi.fn()
    renderPanel({ status: 'results', recordings: BARE_RECORDINGS, more: 'none' }, { byFilters: true, query: '', activeHit: BARE_RECORDINGS[0].key, onOpenRecording })
    const options = screen.getAllByRole('option')
    expect(options).toHaveLength(BARE_RECORDINGS.length)
    expect(options[0].id).toBe(`results-${BARE_RECORDINGS[0].key}`)
    expect(options[0].getAttribute('aria-selected')).toBe('true')
    expect(options[1].getAttribute('aria-selected')).toBe('false')
    expect(options[0].textContent).toContain(BARE_RECORDINGS[0].title)
    expect(options[0].textContent).toContain(BARE_RECORDINGS[0].date)
    expect(screen.queryByLabelText(/match/)).toBeNull()
    await userEvent.click(options[1])
    expect(onOpenRecording).toHaveBeenCalledWith(BARE_RECORDINGS[1])
  })

  test('the order is not offered: the newest come first', () => {
    renderPanel({ status: 'results', recordings: BARE_RECORDINGS, more: 'none' }, { byFilters: true, query: '' })
    expect(screen.queryByRole('button', { name: /^Sort/ })).toBeNull()
  })

  test('nothing found says the filters keep nothing, with Clear filters', () => {
    renderPanel({ status: 'empty' }, { byFilters: true, query: 'l', speakerFilter: SPEAKERS[0] })
    expect(screen.getByText('No recordings match the filters').classList.contains('lead')).toBe(true)
    expect(screen.getByRole('button', { name: 'Clear filters' })).toBeTruthy()
  })
})
