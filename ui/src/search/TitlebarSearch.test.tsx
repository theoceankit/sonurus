import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { ApiProvider } from '../api/ApiProvider'
import { ApiError } from '../api/client'
import { WEEKLY_SYNC_ID } from '../api/fixtures/data'
import { createFixtureClient, type FixtureOptions } from '../api/fixtures/fixture-client'
import { OverlayProvider } from '../OverlayProvider'
import { settingsStore } from '../platform/settings'
import { TitlebarSearch } from './TitlebarSearch'

afterEach(() => vi.restoreAllMocks())

function setup(options: FixtureOptions = {}) {
  const client = createFixtureClient(options)
  const search = vi.spyOn(client, 'search')
  const onOpenHit = vi.fn()
  render(<ApiProvider client={client}><OverlayProvider><TitlebarSearch onOpenHit={onOpenHit} /></OverlayProvider></ApiProvider>)
  return { client, search, onOpenHit }
}

// The field of the title bar, and the one of the panel once it is open.
const titlebarField = () => screen.getAllByLabelText('Search transcripts', { selector: 'input' })[0] as HTMLInputElement
const panelField = () => screen.getByRole('combobox', { name: 'Search transcripts' }) as HTMLInputElement
const panel = () => screen.getByLabelText('Search', { selector: '[role="dialog"]' })
const queryPanel = () => screen.queryByLabelText('Search', { selector: '[role="dialog"]' })
const results = () => within(screen.getByRole('listbox', { name: 'Search results' }))

async function typeQuery(text: string) {
  await userEvent.click(titlebarField())
  await waitFor(() => expect(document.activeElement).toBe(panelField()))
  if (text) await userEvent.type(panelField(), text)
}

describe('opening', () => {
  test('Ctrl K opens the panel over the field from anywhere, its own field in focus', async () => {
    setup()
    await userEvent.keyboard('{Control>}k{/Control}')
    await waitFor(() => expect(document.activeElement).toBe(panelField()))
  })

  test('less than two characters: what the query language can do, and no search', async () => {
    const { search } = setup()
    await typeQuery('r')
    expect(within(panel()).getByText('Search transcripts, titles and notes', { exact: false })).toBeTruthy()
    await new Promise(resolve => setTimeout(resolve, 400))
    expect(search).not.toHaveBeenCalled()
  })
})

describe('results', () => {
  test('come grouped by recording, with the matches marked', async () => {
    setup()
    await typeQuery('release')
    const weekly = await screen.findByRole('group', { name: 'Weekly product sync' })
    expect(within(weekly).getAllByRole('option').length).toBeGreaterThan(0)
    expect(weekly.querySelector('mark')?.textContent?.toLowerCase()).toBe('release')
  })

  test('the arrows move over the hits and Enter opens one; the query stays', async () => {
    const { onOpenHit } = setup()
    await typeQuery('release')
    await screen.findByRole('group', { name: 'Weekly product sync' })
    await userEvent.keyboard('{ArrowDown}{ArrowDown}{ArrowUp}')
    const first = results().getAllByRole('option')[0]
    expect(panelField().getAttribute('aria-activedescendant')).toBe(first.id)
    await userEvent.keyboard('{Enter}')
    expect(onOpenHit).toHaveBeenCalledWith(expect.objectContaining({ recordingId: WEEKLY_SYNC_ID }))
    await waitFor(() => expect(queryPanel()).toBeNull())
    expect(titlebarField().value).toBe('release')
  })

  test('a click on a hit opens its place: a segment by its start, a note by its block', async () => {
    const { onOpenHit } = setup()
    await typeQuery('release')
    const weekly = await screen.findByRole('group', { name: 'Weekly product sync' })
    await userEvent.click(within(weekly).getAllByRole('option').find(option => option.textContent?.includes('Anna Petrova'))!)
    expect(onOpenHit).toHaveBeenLastCalledWith({ recordingId: WEEKLY_SYNC_ID, kind: 'segment', start: 0 })
  })

  test('nothing found, with the filters it was searched with', async () => {
    setup()
    await typeQuery('zeppelin')
    expect(await within(panel()).findByText('No matches for "zeppelin"')).toBeTruthy()
  })
})

describe('Escape', () => {
  test('closes the panel first, then clears the query', async () => {
    setup()
    await typeQuery('release')
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(queryPanel()).toBeNull())
    expect(document.activeElement).toBe(titlebarField())
    expect(titlebarField().value).toBe('release')
    await userEvent.keyboard('{Escape}')
    expect(titlebarField().value).toBe('')
  })
})

describe('a press outside', () => {
  function setupWithNeighbours() {
    const client = createFixtureClient()
    render(
      <ApiProvider client={client}>
        <OverlayProvider>
          <TitlebarSearch onOpenHit={vi.fn()} />
          <button type="button">Elsewhere</button>
          <p>Plain text</p>
        </OverlayProvider>
      </ApiProvider>,
    )
  }

  test('closes the panel at once and leaves the focus where the press landed', async () => {
    setupWithNeighbours()
    await typeQuery('release')
    await userEvent.click(screen.getByRole('button', { name: 'Elsewhere' }))
    await waitFor(() => expect(queryPanel()).toBeNull())
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Elsewhere' }))
    expect(titlebarField().value).toBe('release')
  })

  test('on something that takes no focus, does not give it back to the field', async () => {
    setupWithNeighbours()
    await typeQuery('release')
    await userEvent.click(screen.getByText('Plain text'))
    await waitFor(() => expect(queryPanel()).toBeNull())
    expect(document.activeElement).not.toBe(titlebarField())
  })
})

describe('refusals and failures', () => {
  test('a query the backend refuses shows its words', async () => {
    const { client } = setup()
    vi.spyOn(client, 'search').mockRejectedValue(new ApiError(400, 'A quote is not closed: close it or remove it'))
    await typeQuery('"release')
    expect(await within(panel()).findByText('A quote is not closed: close it or remove it')).toBeTruthy()
  })

  test('a backend that does not answer can be asked again', async () => {
    const { client } = setup()
    const search = vi.spyOn(client, 'search').mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await typeQuery('release')
    await userEvent.click(await within(panel()).findByRole('button', { name: 'Retry' }))
    expect(await screen.findByRole('group', { name: 'Weekly product sync' })).toBeTruthy()
    expect(search).toHaveBeenCalledTimes(2)
  })
})

describe('filters', () => {
  test('a speaker the query names is a filter in one click, and the chip takes it off', async () => {
    const { search } = setup()
    await typeQuery('anna')
    await userEvent.click(await within(panel()).findByRole('button', { name: 'Anna Petrova' }))
    await waitFor(() => expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ q: 'anna', speaker: 'anna.petrova' })))
    await userEvent.click(within(panel()).getByRole('button', { name: 'Remove speaker filter' }))
    await waitFor(() => expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ speaker: undefined })))
  })

  test('a date preset narrows to its days up to today', async () => {
    const { search, client } = setup()
    await typeQuery('release')
    await userEvent.click(within(panel()).getByRole('button', { name: 'Date' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Last 7 days' }))
    const today = client.now()
    const day = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
    const weekAgo = new Date(today)
    weekAgo.setDate(today.getDate() - 6)
    await waitFor(() => expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ from: day(weekAgo), to: day(today) })))
    expect(within(panel()).getByRole('button', { name: 'Date: Last 7 days' })).toBeTruthy()
  })
})

describe('a speaker by @', () => {
  const mentions = () => within(screen.getByRole('listbox', { name: 'Speakers' }))
  const chip = (name: string) => within(panel()).getByRole('button', { name: `Speaker: ${name}` })

  test('@ offers the speakers it fits in place of the results, and Enter makes the first the filter', async () => {
    const { search } = setup()
    await typeQuery('release @an')
    expect(mentions().getAllByRole('option').map(option => option.querySelector('[class*="name"]')?.textContent)).toEqual(['Anna Petrova'])
    expect(screen.queryByRole('listbox', { name: 'Search results' })).toBeNull()
    expect(panelField().getAttribute('aria-activedescendant')).toBe(mentions().getAllByRole('option')[0].id)
    await userEvent.keyboard('{Enter}')
    expect(chip('Anna Petrova')).toBeTruthy()
    expect(panelField().value).toBe('release ')
    await waitFor(() => expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ q: 'release', speaker: 'anna.petrova' })))
    expect(search).not.toHaveBeenCalledWith(expect.objectContaining({ q: expect.stringContaining('@') }))
  })

  test('the arrows move over the speakers; Tab and a click pick one too', async () => {
    setup()
    await typeQuery('@')
    const options = mentions().getAllByRole('option')
    expect(options.length).toBeGreaterThan(2)
    await userEvent.keyboard('{ArrowDown}')
    expect(panelField().getAttribute('aria-activedescendant')).toBe(options[1].id)
    await userEvent.keyboard('{Tab}')
    expect(chip(options[1].querySelector('[class*="name"]')!.textContent!)).toBeTruthy()
    expect(document.activeElement).toBe(panelField())
    await userEvent.type(panelField(), '@ma')
    await userEvent.click(mentions().getByRole('option', { name: /Mark Ellis/ }))
    expect(chip('Mark Ellis')).toBeTruthy()
    expect(panelField().value).toBe('')
  })

  test('Escape closes the speakers first, then the panel', async () => {
    setup()
    await typeQuery('@an')
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('listbox', { name: 'Speakers' })).toBeNull()
    expect(panel()).toBeTruthy()
    expect(panelField().value).toBe('@an')
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(queryPanel()).toBeNull())
  })

  test('a handle written out and a space after it is the speaker', async () => {
    const { search } = setup()
    await typeQuery('@MARK.ELLIS release')
    expect(chip('Mark Ellis')).toBeTruthy()
    expect(panelField().value).toBe('release')
    await waitFor(() => expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ q: 'release', speaker: 'mark.ellis' })))
  })

  test('an @ no speaker has is searched as text', async () => {
    const { search } = setup()
    await typeQuery('@nobody release')
    expect(within(panel()).queryByRole('button', { name: /^Speaker: / })).toBeNull()
    await waitFor(() => expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ q: '@nobody release', speaker: undefined })))
  })

  test('another @ takes the place of the speaker chosen', async () => {
    setup()
    await typeQuery('@mark.ellis @an')
    await userEvent.keyboard('{Enter}')
    expect(chip('Anna Petrova')).toBeTruthy()
    expect(within(panel()).queryByRole('button', { name: 'Speaker: Mark Ellis' })).toBeNull()
  })

  test('Backspace in the empty field takes the speaker off', async () => {
    setup()
    await typeQuery('@an')
    await userEvent.keyboard('{Enter}')
    expect(chip('Anna Petrova')).toBeTruthy()
    await userEvent.keyboard('{Backspace}')
    expect(within(panel()).getByRole('button', { name: 'Speaker' })).toBeTruthy()
  })

  test('the hint says @ is there', async () => {
    setup()
    await typeQuery('r')
    expect(within(panel()).getByText('Type @ to filter by speaker', { exact: false })).toBeTruthy()
  })
})

describe('without words', () => {
  test('a speaker alone lists the recordings they speak in, newest first, and one opens by a click', async () => {
    const { search, onOpenHit } = setup()
    await typeQuery('')
    await userEvent.click(within(panel()).getByRole('button', { name: 'Speaker' }))
    await userEvent.click(await screen.findByRole('option', { name: /Anna Petrova/ }))
    await waitFor(() => expect(search).toHaveBeenLastCalledWith({ q: '', speaker: 'anna.petrova', limit: 20, offset: 0 }))
    const recordings = await results().findAllByRole('option')
    expect(recordings.length).toBeGreaterThan(0)
    expect(within(panel()).queryByRole('button', { name: /^Sort/ })).toBeNull()
    await userEvent.click(panelField())
    await userEvent.keyboard('{ArrowDown}')
    expect(panelField().getAttribute('aria-activedescendant')).toBe(recordings[0].id)
    await userEvent.click(recordings[0])
    expect(onOpenHit).toHaveBeenCalledWith({ recordingId: expect.any(Number), kind: 'title' })
  })

  test('words again bring the hits and the order back', async () => {
    setup()
    await typeQuery('')
    await userEvent.click(within(panel()).getByRole('button', { name: 'Speaker' }))
    await userEvent.click(await screen.findByRole('option', { name: /Anna Petrova/ }))
    await results().findAllByRole('option')
    await userEvent.type(panelField(), 'release')
    expect(await screen.findByRole('group', { name: 'Weekly product sync' })).toBeTruthy()
    expect(within(panel()).getByRole('button', { name: 'Sort: Relevant' })).toBeTruthy()
  })
})

describe('the order', () => {
  test('is by relevance until Newest is picked, which asks again from the first page', async () => {
    const { search } = setup()
    await typeQuery('release')
    await waitFor(() => expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ q: 'release', sort: 'relevance', offset: 0 })))
    await userEvent.click(within(panel()).getByRole('button', { name: 'Sort: Relevant' }))
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Newest' }))
    await waitFor(() => expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ q: 'release', sort: 'newest', offset: 0 })))
  })

  test('stays after the panel closes, as the query and the filters do', async () => {
    setup()
    await typeQuery('release')
    await userEvent.click(within(panel()).getByRole('button', { name: 'Sort: Relevant' }))
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Newest' }))
    await waitFor(() => expect(within(panel()).getByRole('button', { name: 'Sort: Newest' })).toBeTruthy())
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(queryPanel()).toBeNull())
    await userEvent.click(titlebarField())
    expect(await within(panel()).findByRole('button', { name: 'Sort: Newest' })).toBeTruthy()
  })
})

describe('the calendar of the date filter', () => {
  const firstColumn = () => screen.getAllByRole('columnheader')[0].getAttribute('aria-label')

  test('starts the week on the day of the settings, and follows a change at once', async () => {
    await settingsStore().patch({ firstDayOfWeek: 'saturday' })
    setup()
    await typeQuery('release')
    await userEvent.click(within(panel()).getByRole('button', { name: 'Date' }))
    await userEvent.click(await screen.findByRole('button', { name: /^From/ }))
    await waitFor(() => expect(firstColumn()).toBe('Saturday'))
    await act(() => settingsStore().patch({ firstDayOfWeek: 'monday' }))
    expect(firstColumn()).toBe('Monday')
  })

  test('automatic follows the locale: Sunday in en-US', async () => {
    setup()
    await typeQuery('release')
    await userEvent.click(within(panel()).getByRole('button', { name: 'Date' }))
    await userEvent.click(await screen.findByRole('button', { name: /^From/ }))
    await waitFor(() => expect(firstColumn()).toBe('Sunday'))
  })
})

describe('the caret', () => {
  test('stands after the query as the panel opens, and a later focus keeps a selection', async () => {
    setup()
    await typeQuery('release')
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(queryPanel()).toBeNull())
    await userEvent.click(titlebarField())
    await waitFor(() => expect(document.activeElement).toBe(panelField()))
    expect(panelField().selectionStart).toBe('release'.length)
    // Back from a chip with the text selected, typing replaces it.
    await userEvent.click(within(panel()).getByRole('button', { name: 'Date' }))
    await userEvent.keyboard('{Escape}')
    panelField().focus()
    panelField().select()
    await userEvent.keyboard('zeppelin')
    expect(panelField().value).toBe('zeppelin')
  })
})

describe('the clear button of the panel', () => {
  test('clears the query and keeps the panel open on the hint', async () => {
    setup()
    await typeQuery('release')
    await screen.findByRole('group', { name: 'Weekly product sync' })
    await userEvent.click(within(panel()).getByRole('button', { name: 'Clear search' }))
    expect(panelField().value).toBe('')
    expect(document.activeElement).toBe(panelField())
    expect(within(panel()).getByText('Search transcripts, titles and notes', { exact: false })).toBeTruthy()
  })
})
