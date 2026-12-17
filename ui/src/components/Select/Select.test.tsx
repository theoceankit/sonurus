import { render as renderBare, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState, type ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { OverlayProvider } from '../../OverlayProvider'
import { Modal } from '../Modal/Modal'
import { ModalBody } from '../ModalBody/ModalBody'
import { ModalHeader } from '../ModalHeader/ModalHeader'
import { Select, type SelectOption } from './Select'
import css from './Select.module.css?raw'
import fieldCss from '../../styles/field.module.css?raw'

// Names cut to fit show in tooltips, which need the provider of the app.
const render = (ui: ReactElement) => renderBare(ui, { wrapper: OverlayProvider })

const OPTIONS: SelectOption[] = [
  { value: 'tiny', label: 'Whisper Tiny', meta: 'Not installed', disabled: true },
  { value: 'base', label: 'Whisper Base' },
  { value: 'small', label: 'Whisper Small' },
]

function Controlled({ onValueChange = () => {}, start = 'base' }: { onValueChange?: (value: string) => void; start?: string }) {
  const [value, setValue] = useState(start)
  return <Select label="Model" value={value} options={OPTIONS} onValueChange={next => { setValue(next); onValueChange(next) }} />
}

const field = () => screen.getByRole('combobox', { name: 'Model' })
const option = (name: RegExp) => screen.getByRole('option', { name })

test('the field shows the chosen option under its label', () => {
  render(<Controlled />)
  expect(field().textContent?.trim()).toBe('Whisper Base')
})

test('the field is a combobox named by its label, or by aria-label, as a native select', () => {
  const { rerender } = render(<Controlled />)
  expect(field().getAttribute('aria-expanded')).toBe('false')
  rerender(<Select aria-label="Theme" value="base" options={OPTIONS} onValueChange={() => {}} />)
  expect(screen.getByRole('combobox', { name: 'Theme' }).textContent?.trim()).toBe('Whisper Base')
})

test('the list is a listbox of options named by their labels', async () => {
  render(<Controlled />)
  const combobox = field()
  await userEvent.click(combobox)
  const list = screen.getByRole('listbox', { name: 'Model' })
  expect(screen.getAllByRole('option').map(row => row.textContent?.trim())).toEqual(['Whisper TinyNot installed', 'Whisper Base', 'Whisper Small'])
  expect(list.contains(option(/^Whisper Small$/))).toBe(true)
  // The rest of the window is hidden while the list is open, the field too.
  expect(combobox.getAttribute('aria-expanded')).toBe('true')
})

test('picking an option changes the value, marks it and closes the list', async () => {
  const onValueChange = vi.fn()
  render(<Controlled onValueChange={onValueChange} />)
  await userEvent.click(field())
  expect(option(/Whisper Base/).getAttribute('aria-selected')).toBe('true')
  expect(option(/Whisper Small/).getAttribute('aria-selected')).toBe('false')
  await userEvent.click(option(/Whisper Small/))
  expect(onValueChange).toHaveBeenCalledWith('small')
  expect(screen.queryByRole('listbox')).toBeNull()
  expect(field().textContent?.trim()).toBe('Whisper Small')
})

test('a disabled option says why and cannot be picked', async () => {
  const onValueChange = vi.fn()
  render(<Controlled onValueChange={onValueChange} />)
  await userEvent.click(field())
  const tiny = option(/Whisper Tiny/)
  expect(tiny.textContent).toContain('Not installed')
  expect(tiny.getAttribute('aria-disabled')).toBe('true')
  await userEvent.click(tiny)
  expect(onValueChange).not.toHaveBeenCalled()
})

test('the keyboard opens the list on the chosen option and skips a disabled one', async () => {
  render(<Controlled start="small" />)
  field().focus()
  await userEvent.keyboard('{Enter}')
  await userEvent.keyboard('{ArrowDown}{ArrowDown}{ArrowUp}{ArrowUp}{ArrowUp}')
  expect(document.activeElement?.textContent).toBe('Whisper Base')
  await userEvent.keyboard('{Escape}')
  expect(document.activeElement).toBe(field())
})

test('opened by the pointer, the list shows no focus ring on the chosen option; opened by the keyboard, it does', async () => {
  render(<Controlled />)
  field().focus()
  await userEvent.keyboard('{Enter}')
  expect(screen.getByRole('listbox').dataset.input).toBeUndefined()
  await userEvent.keyboard('{Escape}')
  await userEvent.click(field())
  expect(screen.getByRole('listbox').dataset.input).toBe('pointer')
})

test('a value that is none of the options shows the placeholder', () => {
  render(<Select aria-label="Model" value="" placeholder="Checking models..." options={[]} onValueChange={() => {}} />)
  expect(field().textContent?.trim()).toBe('Checking models...')
})

test('disabled, it does not open', async () => {
  render(<Select label="Model" value="base" options={OPTIONS} disabled onValueChange={() => {}} />)
  expect(field()).toHaveProperty('disabled', true)
  await userEvent.click(field())
  expect(screen.queryByRole('listbox')).toBeNull()
})

test('inside a modal the list opens and picks as anywhere else', async () => {
  const onValueChange = vi.fn()
  render(
    <Modal open>
      <ModalHeader title="New transcription" />
      <ModalBody><Controlled onValueChange={onValueChange} /></ModalBody>
    </Modal>,
  )
  await userEvent.click(field())
  await userEvent.click(option(/Whisper Small/))
  expect(onValueChange).toHaveBeenCalledWith('small')
})

test('the list is as wide as the field and never taller than the room it has', () => {
  expect(css).toMatch(/\.list \{[^}]*width: var\(--radix-select-trigger-width\)/)
  expect(css).toMatch(/\.list \{[^}]*max-height: var\(--radix-select-content-available-height\)/)
  expect(css).toMatch(/\.list \{[^}]*overflow-y: auto/)
})

// jsdom does not draw hover: what is checked is the rule that turns it off.
test('hovering the field in focus changes nothing, as for a text field, whatever gave the focus', () => {
  expect(css).toMatch(/\.trigger:focus \{[^}]*--state-hover: transparent/)
})

// jsdom does not work out :focus-visible: what is checked is the rules that draw the ring.
test('the field rings only for a key or while its list is open, not for any focus', () => {
  render(<Controlled />)
  // The field box is the focused control itself here, not a box around a text input.
  expect(field().className).toMatch(/\bfield\b/)
  expect(fieldCss).not.toMatch(/\.field:focus-within \{/)
  expect(fieldCss).toMatch(/\.field:focus-within:where\(:not\(:focus\)\) \{[^}]*box-shadow: inset 0 0 0 var\(--border-width-focus\) var\(--color-focus\)/)
  expect(css).toMatch(/\.trigger:focus-visible \{[^}]*box-shadow: inset 0 0 0 var\(--border-width-focus\) var\(--color-focus\)/)
  expect(css).toMatch(/\.trigger\[data-state='open'\] \{[^}]*box-shadow: inset 0 0 0 var\(--border-width-focus\) var\(--color-focus\)/)
})

describe('a long name, as of a microphone, cut to fit', () => {
  const LONG = 'Built-in Audio Analog Stereo, Studio Microphone of the Meeting Room'
  const MICS: SelectOption[] = [{ value: 'default', label: 'Default' }, { value: 'studio', label: LONG }]
  // jsdom has no layout: a text over 20 characters is wider than its place.
  beforeEach(() => {
    vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockImplementation(function (this: Element) { return (this.textContent?.length ?? 0) * 8 })
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(160)
  })
  afterEach(() => { vi.restoreAllMocks() })

  test('the field shows the whole value in a tooltip', async () => {
    render(<Select label="Microphone" value="studio" options={MICS} onValueChange={() => {}} />)
    await userEvent.tab()
    expect(screen.getByRole('tooltip').textContent).toBe(LONG)
  })

  test('a value that fits has no tooltip', async () => {
    render(<Select label="Microphone" value="default" options={MICS} onValueChange={() => {}} />)
    await userEvent.tab()
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  test('an option of the list reached by the keyboard shows the whole name', async () => {
    render(<Select label="Microphone" value="default" options={MICS} onValueChange={() => {}} />)
    await userEvent.tab()
    await userEvent.keyboard('{Enter}')
    await userEvent.keyboard('{ArrowDown}')
    expect(document.activeElement?.textContent).toBe(LONG)
    expect(screen.getByRole('tooltip').textContent).toBe(LONG)
  })

  test('focus given back to the field as the list closes shows no tooltip', async () => {
    render(<Select label="Microphone" value="studio" options={MICS} onValueChange={() => {}} />)
    await userEvent.click(screen.getByRole('combobox', { name: 'Microphone' }))
    await userEvent.click(screen.getByRole('option', { name: 'Default' }))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('combobox', { name: 'Microphone' })))
    expect(screen.queryByRole('tooltip')).toBeNull()
  })
})
