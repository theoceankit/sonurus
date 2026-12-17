import { render as renderBare, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactElement } from 'react'
import { expect, test, vi } from 'vitest'
import { OverlayProvider } from '../../OverlayProvider'
import { Candidate } from './Candidate'

// Names cut to fit show in tooltips, which need the provider of the app.
const render = (ui: ReactElement) => renderBare(ui, { wrapper: OverlayProvider })

const MARK = { name: 'Mark Ellis', color: 1 } as const

test('shows the avatar, the name and the score as a percentage', () => {
  render(<Candidate speaker={MARK} score={0.816} />)
  expect(screen.getByText('ME')).toBeTruthy()
  expect(screen.getByText('Mark Ellis')).toBeTruthy()
  expect(screen.getByText('82%')).toBeTruthy()
})

test('the mark shows only when the API says suggested, whatever the score', () => {
  const { rerender } = render(<Candidate speaker={MARK} score={0.99} />)
  expect(screen.queryByLabelText('Suggested')).toBeNull()
  rerender(<Candidate speaker={MARK} score={0.2} suggested />)
  expect(screen.getByLabelText('Suggested')).toBeTruthy()
})

test('another speaker shows recordings instead', () => {
  render(<Candidate speaker={MARK} usage="8 recordings" />)
  expect(screen.getByText('8 recordings')).toBeTruthy()
})

test('add new: a plus and the label', () => {
  render(<Candidate kind="add">Add a new speaker</Candidate>)
  expect(screen.getByRole('button', { name: 'Add a new speaker' })).toBeTruthy()
})

test('a click calls back', async () => {
  const onClick = vi.fn()
  render(<Candidate speaker={MARK} onClick={onClick} />)
  await userEvent.click(screen.getByRole('button'))
  expect(onClick).toHaveBeenCalledOnce()
})

test('a speaker of the Speakers section: a badge after the name, then recordings and time', () => {
  render(<Candidate speaker={MARK} usage="8 recordings" time="41:20" badge="same name" />)
  const texts = [...screen.getByRole('button').querySelectorAll('span')].map(span => span.textContent).filter(Boolean)
  expect(texts.slice(-3)).toEqual(['same name', '8 recordings', '41:20'])
})

test('an invited speaker: Invited after the name, Maybe invited for a name that only matches', () => {
  const { rerender } = render(<Candidate speaker={MARK} score={0.5} invited="email" />)
  expect(screen.getByText('Invited')).toBeTruthy()
  rerender(<Candidate speaker={MARK} score={0.5} invited="name" />)
  expect(screen.getByText('Maybe invited')).toBeTruthy()
  expect(screen.queryByText('Invited')).toBeNull()
})

test('an invitee who is no speaker yet: the email under the name', () => {
  render(<Candidate speaker={MARK} email="mark@example.com" />)
  expect(screen.getByText('mark@example.com')).toBeTruthy()
  expect(screen.queryByText(/^@/)).toBeNull()
})
