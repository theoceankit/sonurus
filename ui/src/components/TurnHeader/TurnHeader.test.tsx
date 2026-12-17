import { render as renderBare, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactElement } from 'react'
import { expect, test, vi } from 'vitest'
import { OverlayProvider } from '../../OverlayProvider'
import tokens from '../../styles/tokens.css?raw'
import { TurnHeader } from './TurnHeader'
import css from './TurnHeader.module.css?raw'
import turnHeaderCss from './TurnHeader.module.css?raw'

// Names cut to fit show in tooltips, which need the provider of the app.
const render = (ui: ReactElement) => renderBare(ui, { wrapper: OverlayProvider })

const NAMED = { kind: 'named', name: 'Mark Ellis', color: 1 } as const

test('shows the avatar, the name and the time', () => {
  render(<TurnHeader speaker={NAMED} time="00:05" />)
  expect(screen.getByText('ME')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Mark Ellis' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Go to 00:05' }).textContent).toBe('00:05')
})

test.each([['unknown', 'Unknown speaker 1'], ['unassigned', 'Unassigned']] as const)('%s has the "?" avatar', (kind, name) => {
  render(<TurnHeader speaker={{ kind, name, color: 6 }} time="00:05" />)
  expect(screen.getByText('?')).toBeTruthy()
  expect(screen.getByRole('button', { name })).toBeTruthy()
})

test('a speaker not worked out yet has skeletons in place of the avatar and the name', () => {
  const { container } = render(<TurnHeader speaker={{ kind: 'pending', name: '', color: 6 }} time="00:05" />)
  expect(screen.getByRole('button', { name: 'Speaker not known yet' })).toBeTruthy()
  expect(screen.queryByText('?')).toBeNull()
  expect(container.querySelectorAll('[class*="Skeleton"]')).toHaveLength(2)
})

test('a click on the name asks for the menu and says where to put it', async () => {
  const onOpenMenu = vi.fn()
  render(<TurnHeader speaker={NAMED} time="00:05" onOpenMenu={onOpenMenu} />)
  const name = screen.getByRole('button', { name: 'Mark Ellis' })
  await userEvent.click(name)
  expect(onOpenMenu).toHaveBeenCalledWith(name)
})

test('a click on the avatar asks for the same menu', async () => {
  const onOpenMenu = vi.fn()
  render(<TurnHeader speaker={NAMED} time="00:05" onOpenMenu={onOpenMenu} />)
  await userEvent.click(screen.getByText('ME'))
  expect(onOpenMenu).toHaveBeenCalledWith(screen.getByRole('button', { name: 'Mark Ellis' }))
})

test('the button is named by the speaker, not the initials', () => {
  render(<TurnHeader speaker={NAMED} time="00:05" />)
  const button = screen.getByRole('button', { name: 'Mark Ellis' })
  expect(button.contains(screen.getByText('ME'))).toBe(true)
})

test('a click on the time seeks', async () => {
  const onSeek = vi.fn()
  render(<TurnHeader speaker={NAMED} time="00:05" onSeek={onSeek} />)
  await userEvent.click(screen.getByRole('button', { name: 'Go to 00:05' }))
  expect(onSeek).toHaveBeenCalledOnce()
})

test('open: the name says so', () => {
  render(<TurnHeader speaker={NAMED} time="00:05" open onOpenMenu={() => {}} />)
  expect(screen.getByRole('button', { name: 'Mark Ellis' }).getAttribute('aria-expanded')).toBe('true')
})

test('without a menu the name opens nothing and says so', () => {
  render(<TurnHeader speaker={NAMED} time="00:05" />)
  const name = screen.getByRole('button', { name: 'Mark Ellis' })
  expect(name.getAttribute('aria-disabled')).toBe('true')
  expect(name.getAttribute('aria-haspopup')).toBeNull()
})

test('its buttons take no stop of Tab', async () => {
  render(<TurnHeader speaker={NAMED} time="00:05" />)
  await userEvent.tab()
  expect(document.body).toBe(document.activeElement)
})

test('a name stays on one line of fixed height', () => {
  const rule = css.match(/\.label \{([^}]*)\}/)![1]
  expect(rule).toMatch(/white-space:\s*nowrap/)
  expect(rule).toMatch(/overflow-x:\s*clip/)
  expect(rule).toMatch(/text-overflow:\s*ellipsis/)
  expect(css.match(/\.name \{([^}]*)\}/)![1]).toMatch(/font:\s*var\(--font-body-strong\)/)
})

// A flex item is no narrower than its text unless told, so a long name ran over the time.
test('a long name shrinks to an ellipsis instead of running over the time', () => {
  expect(css.match(/\.label \{([^}]*)\}/)![1]).toMatch(/min-width:\s*0/)
})

// Glyphs from a fallback font would make a line of normal height taller.
test('the font of the name sets its line height', () => {
  expect(tokens).toMatch(/--font-body-strong:[^;]*\/[\d.]+ /)
})

test('no arrow: the time stands 8 px after the name, whatever the state', () => {
  const { container } = render(<TurnHeader speaker={NAMED} time="00:05" open />)
  expect(container.querySelector('svg')).toBeNull()
  expect(turnHeaderCss).toMatch(/\.turnHeader \{[^}]*gap: var\(--space-2\);/)
  expect(turnHeaderCss).not.toMatch(/\.time \{[^}]*margin/)
})

test('the letters are centred, not their line boxes', () => {
  expect(turnHeaderCss).toMatch(/\.label \{[^}]*text-box: trim-both cap alphabetic;/)
  expect(turnHeaderCss).toMatch(/\.timeText \{[^}]*text-box: trim-both cap alphabetic;/)
})

test('the layer of a paragraph under it keeps away from the avatar', () => {
  expect(turnHeaderCss).toMatch(/\.turnHeader \{[^}]*padding: var\(--space-1\) var\(--space-2\);/)
})

test('a long name cut before the time shows whole in a tooltip, one that fits does not', async () => {
  const LONG = { kind: 'named', name: 'Alexandra Konstantinopolskaya-Wellington', color: 2 } as const
  render(<><TurnHeader speaker={NAMED} time="00:05" /><TurnHeader speaker={LONG} time="00:12" /></>)
  // jsdom has no layout: the long name is wider than its place.
  const label = screen.getByText(LONG.name)
  Object.defineProperty(label, 'scrollWidth', { configurable: true, value: 400 })
  Object.defineProperty(label, 'clientWidth', { configurable: true, value: 120 })
  // The buttons take no stop of Tab: the list moves to them with the arrow keys.
  screen.getByRole('button', { name: 'Mark Ellis' }).focus()
  expect(screen.queryByRole('tooltip')).toBeNull()
  screen.getByRole('button', { name: LONG.name }).focus()
  expect((await screen.findByRole('tooltip')).textContent).toBe(LONG.name)
})
