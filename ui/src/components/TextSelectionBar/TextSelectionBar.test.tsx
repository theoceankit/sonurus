import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'
import { TextSelectionBar, type SelectionHighlight } from './TextSelectionBar'

const highlight = (change: Partial<SelectionHighlight> = {}): SelectionHighlight => ({
  touches: false, onHighlight: vi.fn(), onRemove: vi.fn(), onComment: vi.fn(), ...change,
})

const labels = () => screen.getAllByRole('button').map(button => button.textContent!.trim())

describe('TextSelectionBar', () => {
  test('without a note to quote into there is no Quote', () => {
    render(<TextSelectionBar onCopy={() => {}} />)
    expect(screen.getByRole('button', { name: 'Copy' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Quote' })).toBeNull()
  })

  test('Quote stands between Copy and the highlight actions', () => {
    render(<TextSelectionBar onCopy={() => {}} onQuote={() => {}} highlight={highlight()} />)
    expect(labels()).toEqual(['Copy', 'Quote', 'Highlight', 'Comment'])
  })

  test('Highlight and Comment act on the selection', () => {
    const actions = highlight()
    render(<TextSelectionBar onCopy={() => {}} highlight={actions} />)
    fireEvent.click(screen.getByRole('button', { name: 'Highlight' }))
    fireEvent.click(screen.getByRole('button', { name: 'Comment' }))
    expect(actions.onHighlight).toHaveBeenCalledOnce()
    expect(actions.onComment).toHaveBeenCalledOnce()
  })

  test('a selection over highlighted words gets Remove highlight in place of Highlight', () => {
    const actions = highlight({ touches: true })
    render(<TextSelectionBar onCopy={() => {}} highlight={actions} />)
    expect(labels()).toEqual(['Copy', 'Remove highlight', 'Comment'])
    fireEvent.click(screen.getByRole('button', { name: 'Remove highlight' }))
    expect(actions.onRemove).toHaveBeenCalledOnce()
  })

  test('in the queue the highlight actions are off', () => {
    render(<TextSelectionBar onCopy={() => {}} highlight={highlight({ disabled: true })} />)
    for (const name of ['Highlight', 'Comment']) expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(true)
  })
})
