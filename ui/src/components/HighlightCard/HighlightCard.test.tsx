import * as RadixTooltip from '@radix-ui/react-tooltip'
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'
import { HighlightCard } from './HighlightCard'

function setup(props: Partial<Parameters<typeof HighlightCard>[0]> = {}) {
  const anchor = document.createElement('mark')
  document.body.append(anchor)
  const actions = { onSaveComment: vi.fn(), onDeleteComment: vi.fn(), onRemoveHighlight: vi.fn(), onClose: vi.fn() }
  render(<RadixTooltip.Provider><HighlightCard anchor={anchor} comment={null} {...actions} {...props} /></RadixTooltip.Provider>)
  return actions
}

const button = (name: string) => screen.getByRole('button', { name })

describe('HighlightCard', () => {
  test('shows the comment with its lines and the ways to change it', () => {
    setup({ comment: 'Line one\nLine two' })
    expect(screen.getByText(/Line one/).textContent).toBe('Line one\nLine two')
    expect(screen.getAllByRole('button').map(node => node.textContent!.trim())).toEqual(['Edit', 'Remove highlight'])
  })

  test('its buttons are a toolbar, as over selected text', () => {
    setup()
    expect(screen.getByRole('toolbar', { name: 'Highlight' })).toBeTruthy()
    expect(screen.getAllByRole('button').map(node => node.textContent!.trim())).toEqual(['Comment', 'Remove highlight'])
  })

  test('without a comment it offers to add one', () => {
    const actions = setup()
    fireEvent.click(button('Comment'))
    fireEvent.change(screen.getByRole('textbox', { name: 'Comment' }), { target: { value: '  First\nSecond  ' } })
    fireEvent.click(button('Save'))
    expect(actions.onSaveComment).toHaveBeenCalledWith('First\nSecond')
  })

  test('Ctrl+Enter saves, a blank comment saves as none', () => {
    const actions = setup({ comment: 'Old', editing: true })
    const field = screen.getByRole('textbox', { name: 'Comment' }) as HTMLTextAreaElement
    expect(field.value).toBe('Old')
    expect(document.activeElement).toBe(field)
    expect(screen.queryByText(/to save/)).toBeNull()
    fireEvent.change(field, { target: { value: '   ' } })
    fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true })
    expect(actions.onSaveComment).toHaveBeenCalledWith(null)
  })

  test('Escape leaves the field and keeps the comment', () => {
    const actions = setup({ comment: 'Old' })
    fireEvent.click(button('Edit'))
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Comment' }), { key: 'Escape' })
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.getByText('Old')).toBeTruthy()
    expect(actions.onSaveComment).not.toHaveBeenCalled()
    expect(actions.onClose).not.toHaveBeenCalled()
  })

  test('cancelling the field Comment opened for a new highlight closes the card', () => {
    const actions = setup({ editing: true })
    fireEvent.click(button('Cancel'))
    expect(actions.onClose).toHaveBeenCalledOnce()
  })

  test('the field of a comment there is deletes it with the trash', () => {
    const actions = setup({ comment: 'Old' })
    fireEvent.click(button('Edit'))
    fireEvent.click(button('Delete comment'))
    expect(actions.onDeleteComment).toHaveBeenCalledOnce()
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  test('the field of a new comment has no trash', () => {
    setup({ editing: true })
    expect(screen.queryByRole('button', { name: 'Delete comment' })).toBeNull()
  })

  test('Remove highlight takes the whole highlight', () => {
    const actions = setup({ comment: 'Old' })
    fireEvent.click(button('Remove highlight'))
    expect(actions.onRemoveHighlight).toHaveBeenCalledOnce()
  })

  test('read only it shows the comment and nothing to change', () => {
    setup({ comment: 'Old', readOnly: true, editing: true })
    expect(screen.getByText('Old')).toBeTruthy()
    expect(screen.queryAllByRole('button')).toEqual([])
    expect(screen.queryByRole('textbox')).toBeNull()
  })
})
