import { act, render as renderBare, screen } from '@testing-library/react'
import type { ReactElement } from 'react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { OverlayProvider } from '../../OverlayProvider'
import { ReviewCard } from './ReviewCard'
import reviewCardCss from './ReviewCard.module.css?raw'
import inspectorCss from '../Inspector/Inspector.module.css?raw'
import voiceClipCss from '../VoiceClip/VoiceClip.module.css?raw'

// The New speaker button has a tooltip, which needs the overlays of the app.
const render = (ui: ReactElement) => renderBare(ui, { wrapper: OverlayProvider })

const UNKNOWN = { kind: 'unknown', name: 'Unknown speaker 1' } as const
const CANDIDATES = [
  { id: 'mark', name: 'Mark Ellis', colorIndex: 0, score: 0.82, suggested: true },
  { id: 'lena', name: 'Lena Kovacs', colorIndex: 3, score: 0.41, suggested: false },
]
const CLIP = { duration: '0:04', text: 'That was me.', progress: 0 }

const card = (props = {}) => render(<ReviewCard speaker={UNKNOWN} clip={CLIP} candidates={CANDIDATES} {...props} />)

test('shows the speaker, the candidates and More speakers', () => {
  card()
  expect(screen.getByText('Unknown speaker 1')).toBeTruthy()
  expect(screen.getByRole('button', { name: /Mark Ellis/ })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'More speakers' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Search speakers' })).toBeNull()
})

test('New speaker sits by Select speaker, for an unknown speaker and a possible match', () => {
  const { rerender } = card()
  const header = () => screen.getByText('Select speaker').parentElement!
  expect(header().contains(screen.getByRole('button', { name: 'New speaker' }))).toBe(true)
  rerender(<ReviewCard speaker={{ name: 'Oliver Grant', color: 3 }} possibleMatch clip={CLIP} candidates={CANDIDATES} />)
  expect(header().contains(screen.getByRole('button', { name: 'New speaker' }))).toBe(true)
})

// Above, it would cover the length and the text of the clip over the button.
test('the tooltip of New speaker shows below the button', async () => {
  card()
  act(() => screen.getByRole('button', { name: 'New speaker' }).focus())
  expect((await screen.findByRole('tooltip')).textContent).toBe('New speaker')
  expect(document.querySelector('[data-side]')?.getAttribute('data-side')).toBe('bottom')
})

test('Assign waits for a choice', () => {
  const { rerender } = card()
  expect((screen.getByRole('button', { name: 'Assign' }) as HTMLButtonElement).disabled).toBe(true)
  rerender(<ReviewCard speaker={UNKNOWN} clip={CLIP} candidates={CANDIDATES} selectedId="lena" />)
  expect((screen.getByRole('button', { name: 'Assign' }) as HTMLButtonElement).disabled).toBe(false)
  expect(screen.getByRole('button', { name: /Lena Kovacs/ }).getAttribute('aria-pressed')).toBe('true')
})

test('every action calls back', async () => {
  const handlers = { onSelect: vi.fn(), onMore: vi.fn(), onNewSpeaker: vi.fn(), onSkip: vi.fn(), onAssign: vi.fn(), onClose: vi.fn() }
  card({ ...handlers, selectedId: 'mark' })
  await userEvent.click(screen.getByRole('button', { name: /Lena Kovacs/ }))
  expect(handlers.onSelect).toHaveBeenCalledWith('lena')
  await userEvent.click(screen.getByRole('button', { name: 'More speakers' }))
  await userEvent.click(screen.getByRole('button', { name: 'New speaker' }))
  await userEvent.click(screen.getByRole('button', { name: 'Skip' }))
  await userEvent.click(screen.getByRole('button', { name: 'Assign' }))
  await userEvent.click(screen.getByRole('button', { name: 'Close review' }))
  for (const handler of [handlers.onMore, handlers.onNewSpeaker, handlers.onSkip, handlers.onAssign, handlers.onClose]) expect(handler).toHaveBeenCalledOnce()
})

test('the text of the clip opens with the chevron', async () => {
  card()
  expect(screen.queryByText('That was me.')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Show text' }))
  expect(screen.getByText('That was me.')).toBeTruthy()
})

test('no clip, no player, and the rest stays', () => {
  card({ clip: null })
  expect(screen.queryByRole('button', { name: 'Play clip' })).toBeNull()
  expect(screen.getByRole('button', { name: /Mark Ellis/ })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Skip' })).toBeTruthy()
})

test('no candidates: More speakers stays', () => {
  card({ candidates: [] })
  expect(screen.getByText('Select speaker')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'More speakers' })).toBeTruthy()
})

test('possible match says so', () => {
  card({ speaker: { name: 'Oliver Grant', color: 3 }, possibleMatch: true })
  expect(screen.getByText('Possible match')).toBeTruthy()
})

test('in the inspector a long clip scrolls inside the card, so the buttons stay where they are', () => {
  // The text inside the clip gives way by the rule in VoiceClip.module.css.
  expect(reviewCardCss).toMatch(/@container inspector-panel \(min-height: \d+px\) \{[\s\S]*\.clip \{[^}]*min-height: 0;/)
  expect(voiceClipCss).toMatch(/@container inspector-panel \(min-height: \d+px\) \{[\s\S]*\.text \{[^}]*min-height: 0;/)
  expect(inspectorCss).toMatch(/\.panel \{[^}]*container: inspector-panel \/ size;/)
  expect(inspectorCss).toMatch(/@container inspector-panel \(min-height: \d+px\) \{\s*\.dockBox,\s*\.dockPart,\s*\.dock,\s*\.dockBody \{\s*flex: 0 1 auto;\s*min-height: 0;/)
})

test('the clip keeps the heights of its waveform', () => {
  card({ clip: { ...CLIP, heights: [0.25, 1] } })
  const bars = [...screen.getByText('0:04').previousElementSibling!.children] as HTMLElement[]
  expect(bars.map(bar => bar.style.height)).toEqual(['25%', '100%'])
})

test('an invited candidate is marked, by email as a fact and by name as a hint', () => {
  card({ candidates: [{ ...CANDIDATES[0], invited: 'name' }, { ...CANDIDATES[1], invited: 'email' }] })
  expect(screen.getByRole('button', { name: /Mark Ellis/ }).textContent).toContain('Maybe invited')
  expect(screen.getByRole('button', { name: /Lena Kovacs/ }).textContent).toContain('Invited')
  expect(screen.getByRole('button', { name: /Lena Kovacs/ }).textContent).not.toContain('Maybe')
})
