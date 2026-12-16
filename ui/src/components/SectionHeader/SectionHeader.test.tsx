import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { IconButton } from '../IconButton/IconButton'
import { SectionHeader } from './SectionHeader'

test('shows the title alone', () => {
  const { container } = render(<SectionHeader title="Speakers" />)
  expect(container.firstElementChild?.childElementCount).toBe(1)
  expect(screen.getByText('Speakers')).toBeTruthy()
})

test('shows a meta text, also 0', () => {
  render(<SectionHeader title="Speakers" meta="0" />)
  expect(screen.getByText('0')).toBeTruthy()
})

test('shows an action', () => {
  render(<SectionHeader title="Speakers" action={<IconButton icon="search" label="Search speakers" />} />)
  expect(screen.getByRole('button', { name: 'Search speakers' })).toBeTruthy()
})

test('meta and action together are a type error', () => {
  // @ts-expect-error the trailing slot holds one of them
  const wrong = () => <SectionHeader title="A" meta="1" action={null} />
  expect(wrong).toBeTypeOf('function')
})

test('with onExpandedChange the header is a button that says whether it is expanded', async () => {
  const onExpandedChange = vi.fn()
  const { rerender } = render(<SectionHeader title="Earlier" expanded onExpandedChange={onExpandedChange} />)
  const button = screen.getByRole('button', { name: 'Earlier' })
  expect(button.getAttribute('aria-expanded')).toBe('true')
  await userEvent.click(button)
  expect(onExpandedChange).toHaveBeenLastCalledWith(false)
  rerender(<SectionHeader title="Earlier" expanded={false} meta="13" onExpandedChange={onExpandedChange} />)
  expect(button.getAttribute('aria-expanded')).toBe('false')
  expect(button.textContent).toContain('13')
  button.focus()
  await userEvent.keyboard('{Enter}')
  expect(onExpandedChange).toHaveBeenLastCalledWith(true)
  await userEvent.keyboard(' ')
  expect(onExpandedChange).toHaveBeenCalledTimes(3)
})

test('a header that folds shows a chevron before its title, turned while folded', () => {
  const { container, rerender } = render(<SectionHeader title="Earlier" expanded onExpandedChange={() => {}} />)
  const chevron = () => container.querySelector('[data-chevron]')!
  expect(chevron().compareDocumentPosition(screen.getByText('Earlier')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(chevron().hasAttribute('data-folded')).toBe(false)
  rerender(<SectionHeader title="Earlier" expanded={false} onExpandedChange={() => {}} />)
  expect(chevron().hasAttribute('data-folded')).toBe(true)
})

test('without onExpandedChange the header is no button', () => {
  render(<SectionHeader title="Earlier" />)
  expect(screen.queryByRole('button')).toBeNull()
})
