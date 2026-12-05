import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { ApiProvider } from '../../api/ApiProvider'
import { DESIGN_REVIEW_ID } from '../../api/fixtures/data'
import { createFixtureClient } from '../../api/fixtures/fixture-client'
import type { Playback } from '../../media/playback'
import { OverlayProvider } from '../../OverlayProvider'
import { createMockElectronAPI } from '../../platform/electron-api-mock'
import { dismissAllToasts } from '../../components/Toast/toast-store'
import { EditorScreen } from './EditorScreen'

afterEach(() => {
  dismissAllToasts()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function readyPlayback() {
  const state = { currentTime: 0, duration: 53, paused: true, rate: 1, volume: 1, status: 'ready' as const }
  const playback: Playback = {
    getState: () => state,
    subscribe: () => () => {},
    load: () => {},
    reload: () => {},
    toggle: vi.fn(),
    seek: vi.fn(),
    setRate: () => {},
    setVolume: () => {},
  }
  return playback
}

const center = () => screen.getByRole('main', { name: 'Transcript' })
const inspector = () => screen.getByRole('region', { name: 'Inspector' })
const heading = () => within(center()).getByRole('heading', { level: 1 }).textContent
const titlebarField = () => screen.getAllByLabelText('Search transcripts', { selector: 'input' })[0] as HTMLInputElement

async function openDesignReview({ notesInCentre = false } = {}) {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => 1200)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  window.electronAPI = createMockElectronAPI()
  const playback = readyPlayback()
  render(
    <ApiProvider client={createFixtureClient()}>
      <OverlayProvider><EditorScreen initialSelectedId={DESIGN_REVIEW_ID} playback={playback} initialNotes={{ inCentre: notesInCentre }} /></OverlayProvider>
    </ApiProvider>,
  )
  if (notesInCentre) await within(center()).findByRole('textbox', { name: 'Notes' })
  else await waitFor(() => expect(heading()).toBe('Design review'))
  return playback
}

// Searches for "redesign": said by Lena in the weekly sync, at 0:29, and in its note.
async function searchRedesign() {
  await userEvent.click(titlebarField())
  const field = await screen.findByRole('combobox', { name: 'Search transcripts' })
  await userEvent.type(field, 'redesign')
  return screen.findByRole('group', { name: 'Weekly product sync' })
}

describe('opening a hit of the search', () => {
  test('a segment: its recording opens, its paragraph is marked and in focus, the player is at its start and not playing', async () => {
    const playback = await openDesignReview()
    const weekly = await searchRedesign()
    await userEvent.click(within(weekly).getAllByRole('option').find(option => option.textContent?.includes('Lena Kovacs'))!)
    await waitFor(() => expect(heading()).toBe('Weekly product sync'))
    const paragraph = await waitFor(() => {
      const found = center().querySelector<HTMLElement>('[data-segment-start="29"]')
      expect(found?.hasAttribute('data-located')).toBe(true)
      return found!
    })
    expect(document.activeElement).toBe(paragraph)
    expect(playback.seek).toHaveBeenCalledWith(29)
    expect(playback.toggle).not.toHaveBeenCalled()
  })

  test('Back goes to the recording before, and the query stays in the field', async () => {
    await openDesignReview()
    const weekly = await searchRedesign()
    await userEvent.click(within(weekly).getAllByRole('option')[0])
    await waitFor(() => expect(heading()).toBe('Weekly product sync'))
    await userEvent.click(screen.getByLabelText('Back', { selector: 'button' }))
    await waitFor(() => expect(heading()).toBe('Design review'))
    expect(titlebarField().value).toBe('redesign')
  })

  test('a block of the note: the Notes tab opens on it, marked', async () => {
    await openDesignReview()
    const weekly = await searchRedesign()
    await userEvent.click(within(weekly).getAllByRole('option').find(option => option.textContent?.includes('Note'))!)
    await waitFor(() => expect(within(inspector()).getByRole('tab', { name: 'Notes' }).getAttribute('aria-selected')).toBe('true'))
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView')
    await waitFor(() => expect(inspector().querySelector('[data-located-mark]')).not.toBeNull())
    expect(scrolled.mock.contexts.some(element => (element as Element).textContent === 'Ship the import fix before the redesign')).toBe(true)
  })

  test('with the note in the centre, a segment shows in the Transcript tab and a block of the note in the centre', async () => {
    await openDesignReview({ notesInCentre: true })
    let weekly = await searchRedesign()
    await userEvent.click(within(weekly).getAllByRole('option').find(option => option.textContent?.includes('Lena Kovacs'))!)
    await waitFor(() => expect(within(inspector()).getByRole('tab', { name: 'Transcript' }).getAttribute('aria-selected')).toBe('true'))
    await waitFor(() => expect(inspector().querySelector('[data-segment-start="29"]')?.hasAttribute('data-located')).toBe(true))
    await userEvent.click(within(inspector()).getByRole('tab', { name: 'Speakers' }))
    weekly = await searchRedesign()
    await userEvent.click(within(weekly).getAllByRole('option').find(option => option.textContent?.includes('Note'))!)
    await waitFor(() => expect(center().querySelector('[data-located-mark]')).not.toBeNull())
    expect(within(inspector()).getByRole('tab', { name: 'Speakers' }).getAttribute('aria-selected')).toBe('true')
  })
})
