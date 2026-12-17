import { act, render as renderBare, screen } from '@testing-library/react'
import type { ReactElement } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { OverlayProvider } from '../../OverlayProvider'
import { PartialTranscript, type TextPiece } from './PartialTranscript'

// Names cut to fit show in tooltips, which need the provider of the app.
const render = (ui: ReactElement) => renderBare(ui, { wrapper: OverlayProvider })

const piece = (i: number, text = `Piece number ${i} has five words.`): TextPiece => ({ start: i * 30, end: i * 30 + 28, text })
const pieces = (n: number) => Array.from({ length: n }, (_, i) => piece(i))
const shown = (container: HTMLElement) => container.textContent ?? ''
// Each word comes with a render, which sets the timer of the next.
const wait = (ms: number) => {
  for (let t = 0; t < ms; t += 20) act(() => { vi.advanceTimersByTime(20) })
}

let reduced = false
beforeEach(() => {
  reduced = false
  vi.useFakeTimers()
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: reduced && query.includes('reduce'), media: query, addEventListener() {}, removeEventListener() {},
  }))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

test('text there when it opens shows whole at once', () => {
  const { container } = render(<PartialTranscript pieces={pieces(3)} />)
  expect(shown(container)).toContain('Piece number 2 has five words.')
})

test('new text is typed a word at a time', () => {
  const { container, rerender } = render(<PartialTranscript pieces={pieces(1)} />)
  rerender(<PartialTranscript pieces={pieces(2)} />)
  expect(shown(container)).not.toContain('Piece number 1')
  wait(40)
  expect(shown(container)).toContain('Piece ')
  expect(shown(container)).not.toContain('Piece number 1 has')
  wait(1000)
  expect(shown(container)).toContain('Piece number 1 has five words.')
})

test('a whole text that comes at once, as on connecting mid-job, shows at once', () => {
  const { container, rerender } = render(<PartialTranscript pieces={[]} />)
  rerender(<PartialTranscript pieces={pieces(12)} />)
  expect(shown(container)).toContain('Piece number 11 has five words.')
})

test('with reduced motion new text shows at once', () => {
  reduced = true
  const { container, rerender } = render(<PartialTranscript pieces={pieces(1)} />)
  rerender(<PartialTranscript pieces={pieces(2)} />)
  act(() => { vi.advanceTimersByTime(0) })
  expect(shown(container)).toContain('Piece number 1 has five words.')
})

test('each piece is a turn of a speaker not worked out yet, with its start', () => {
  render(<PartialTranscript pieces={pieces(2)} />)
  expect(screen.getAllByRole('button', { name: 'Speaker not known yet' })).toHaveLength(2)
  expect(screen.getByText('00:30')).toBeTruthy()
})

test('the line under the text shows while more is on its way, after the typing, never before the first piece', () => {
  const { rerender } = render(<PartialTranscript pieces={[]} pending />)
  expect(screen.queryByText('Transcribing…')).toBeNull()
  rerender(<PartialTranscript pieces={pieces(1)} pending />)
  wait(1000)
  expect(screen.getByText('Transcribing…')).toBeTruthy()
  rerender(<PartialTranscript pieces={pieces(2)} pending />)
  expect(screen.queryByText('Transcribing…')).toBeNull()
  wait(2000)
  expect(screen.getByText('Transcribing…')).toBeTruthy()
  rerender(<PartialTranscript pieces={pieces(2)} />)
  expect(screen.queryByText('Transcribing…')).toBeNull()
})

test('a text that starts over is typed from its start', () => {
  const { container, rerender } = render(<PartialTranscript pieces={pieces(2)} />)
  rerender(<PartialTranscript pieces={[]} />)
  rerender(<PartialTranscript pieces={[piece(0, 'Fresh start here.')]} />)
  wait(1000)
  expect(shown(container)).toContain('Fresh start here.')
  expect(shown(container)).not.toContain('Piece number')
})

test('a stretch left out to keep up is marked with its length, not as a turn', () => {
  const { container } = render(<PartialTranscript pieces={[piece(0), { start: 30, end: 102, text: '', skipped: true }, piece(4)]} />)
  expect(shown(container)).toContain('Skipped 1:12 to keep up')
  expect(screen.getAllByRole('button', { name: 'Speaker not known yet' })).toHaveLength(2)
})

test('lighter text goes on from where the pieces end, whole at once', () => {
  const tail = [piece(0, 'Live text already redone.'), piece(1, 'Live text still ahead.')]
  const { container } = render(<PartialTranscript pieces={[piece(0)]} tail={tail} />)
  expect(shown(container)).toContain('Live text still ahead.')
  expect(shown(container)).not.toContain('Live text already redone.')
})

test('lighter text waits until the new pieces are typed', () => {
  const tail = [piece(2, 'Live text ahead.')]
  const { container, rerender } = render(<PartialTranscript pieces={[piece(0)]} tail={tail} />)
  rerender(<PartialTranscript pieces={pieces(2)} tail={tail} />)
  expect(shown(container)).not.toContain('Live text ahead.')
  wait(1000)
  expect(shown(container)).toContain('Live text ahead.')
})
