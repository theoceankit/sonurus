import { render as renderBare, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactElement } from 'react'
import { describe, expect, test, vi } from 'vitest'
import { OverlayProvider } from '../../OverlayProvider'
import { QueueRow } from './QueueRow'

// Titles cut to fit show in tooltips, which need the provider of the app.
const render = (ui: ReactElement) => renderBare(ui, { wrapper: OverlayProvider })

test('each state is named for a screen reader: the running job turns, a failed one has a dot, a waiting one shows nothing', () => {
  const { rerender } = render(<QueueRow title="A" status="running" />)
  screen.getByRole('img', { name: 'Transcribing' })
  rerender(<QueueRow title="A" status="failed" />)
  screen.getByRole('img', { name: 'Failed' })
  rerender(<QueueRow title="A" status="waiting" />)
  screen.getByRole('img', { name: 'Waiting' })
})

test('the keys that move the row are on its button, which takes the focus', () => {
  const { container } = render(<QueueRow title="A" status="waiting" keyShortcuts="Alt+ArrowUp Alt+ArrowDown" />)
  expect(screen.getByRole('button', { name: /A$/ }).getAttribute('aria-keyshortcuts')).toBe('Alt+ArrowUp Alt+ArrowDown')
  expect(container.querySelectorAll('[aria-keyshortcuts]')).toHaveLength(1)
})

test('a click on the row selects it; its own buttons act apart', async () => {
  const onClick = vi.fn()
  const onRetry = vi.fn()
  render(<QueueRow title="Weekly sync" status="failed" current onClick={onClick} actions={<button type="button" onClick={onRetry}>Retry</button>} />)
  const row = screen.getByRole('button', { name: /Weekly sync/ })
  expect(row.getAttribute('aria-current')).toBe('true')
  await userEvent.click(row)
  await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(onClick).toHaveBeenCalledOnce()
  expect(onRetry).toHaveBeenCalledOnce()
})

test('the open job and the selected ones are told apart, as recordings are', () => {
  const { rerender, container } = render(<QueueRow title="Weekly sync" status="waiting" current selected />)
  const row = screen.getByRole('button', { name: /Weekly sync/ })
  expect(row.getAttribute('aria-current')).toBe('true')
  expect(row.getAttribute('aria-pressed')).toBe('true')
  expect((container.firstChild as HTMLElement).className).toMatch(/selected/)
  // The open job taken out of the selection keeps a lighter fill.
  rerender(<QueueRow title="Weekly sync" status="waiting" current selected={false} />)
  expect(row.getAttribute('aria-pressed')).toBe('false')
  expect((container.firstChild as HTMLElement).className).toMatch(/current/)
  expect((container.firstChild as HTMLElement).className).not.toMatch(/selected/)
  // A row that cannot be selected says nothing of it.
  rerender(<QueueRow title="Weekly sync" status="waiting" />)
  expect(row.getAttribute('aria-pressed')).toBeNull()
  expect(row.getAttribute('aria-current')).toBeNull()
})

test('while the queue is paused, the job whose turn it is has a grey dot that says why', async () => {
  render(<QueueRow title="Weekly sync" status="waiting" paused="Paused while recording" />)
  const dot = screen.getByRole('img', { name: 'Paused while recording' })
  expect(screen.getByRole('button', { name: /Weekly sync/ }).textContent).toBe('Weekly sync')
  await userEvent.hover(dot)
  expect((await screen.findByRole('tooltip')).textContent).toBe('Paused while recording')
})

test('the paused tooltip comes over the whole row, not only its dot; a row not paused has none', async () => {
  const { rerender } = render(<QueueRow title="Weekly sync" status="waiting" paused="Paused" actions={<button type="button">More</button>} />)
  await userEvent.hover(screen.getByText('Weekly sync'))
  expect((await screen.findByRole('tooltip')).textContent).toBe('Paused')
  screen.getByRole('img', { name: 'Paused' })
  await userEvent.unhover(screen.getByText('Weekly sync'))
  rerender(<QueueRow title="Weekly sync" status="waiting" actions={<button type="button">More</button>} />)
  await userEvent.hover(screen.getByText('Weekly sync'))
  await new Promise(resolve => setTimeout(resolve, 400))
  expect(screen.queryByRole('tooltip')).toBeNull()
})

describe('a title cut to fit', () => {
  const LONG = 'Quarterly planning with the design, research and engineering teams'
  // jsdom has no layout: the title is wider than its place.
  const cutTitle = () => {
    const title = screen.getByText(LONG, { selector: 'span' })
    Object.defineProperty(title, 'scrollWidth', { configurable: true, value: 400 })
    Object.defineProperty(title, 'clientWidth', { configurable: true, value: 120 })
  }

  test('shows whole in a tooltip', async () => {
    render(<QueueRow title={LONG} status="waiting" />)
    cutTitle()
    await userEvent.hover(screen.getByText(LONG))
    expect((await screen.findByRole('tooltip')).textContent).toBe(LONG)
  })

  test('on a paused row, the tooltip says the title and why it stands', async () => {
    render(<QueueRow title={LONG} status="waiting" paused="Paused while recording" />)
    cutTitle()
    await userEvent.hover(screen.getByText(LONG))
    expect((await screen.findByRole('tooltip')).textContent).toBe(`${LONG} (Paused while recording)`)
  })
})
