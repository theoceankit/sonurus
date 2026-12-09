import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { ApiProvider } from '../../api/ApiProvider'
import { ApiError } from '../../api/client'
import { createFixtureClient, type FixtureOptions } from '../../api/fixtures/fixture-client'
import { App } from '../../App'
import { dismissAllToasts } from '../../components/Toast/toast-store'
import { OverlayProvider } from '../../OverlayProvider'
import { createMockElectronAPI } from '../../platform/electron-api-mock'
import { DEFAULT_SETTINGS } from '../../platform/settings'
import { findDialog, findTitlebarButton } from '../../test-queries'

afterEach(() => {
  dismissAllToasts()
  vi.unstubAllGlobals()
})

const SWITCH = 'Let AI agents use Sonorus'
const ADDRESS = 'http://127.0.0.1:8000/mcp'
const COMMAND = 'claude mcp add --transport http --scope user sonorus http://127.0.0.1:8000/mcp'

async function setup(options: FixtureOptions = {}) {
  const bridge = createMockElectronAPI()
  await bridge.writeSettings(DEFAULT_SETTINGS)
  vi.stubGlobal('electronAPI', bridge)
  const client = createFixtureClient(options)
  render(<ApiProvider client={client}><OverlayProvider><App /></OverlayProvider></ApiProvider>)
  await screen.findByRole('region', { name: 'This week' })
  await userEvent.click(await findTitlebarButton('Settings'))
  const settings = await findDialog('Settings')
  await userEvent.click(within(settings).getByRole('tab', { name: 'Integrations' }))
  await within(settings).findByRole('heading', { name: 'Integrations' })
  return { bridge, client, settings }
}

const toggle = () => screen.getByRole('switch', { name: SWITCH })
const connect = () => screen.queryByRole('heading', { name: 'Connect Claude Code' })

test('off by default: the switch alone, nothing to connect to', async () => {
  await setup()
  await waitFor(() => expect(toggle().getAttribute('aria-checked')).toBe('false'))
  expect(connect()).toBeNull()
  expect(screen.queryByText(COMMAND)).toBeNull()
})

test('switched on: the backend keeps it and the way to connect shows', async () => {
  const { client } = await setup()
  await userEvent.click(toggle())
  await waitFor(() => expect(toggle().getAttribute('aria-checked')).toBe('true'))
  expect(await client.getMcpEnabled()).toBe(true)
  expect(await screen.findByRole('heading', { name: 'Connect Claude Code' })).toBeTruthy()
  expect(screen.getByText(ADDRESS)).toBeTruthy()
  expect(screen.getByText(COMMAND)).toBeTruthy()
})

test('switched off again: the way to connect goes', async () => {
  const { client } = await setup()
  await client.setMcpEnabled(true)
  await userEvent.click(within(await findDialog('Settings')).getByRole('tab', { name: 'General' }))
  await userEvent.click(within(await findDialog('Settings')).getByRole('tab', { name: 'Integrations' }))
  await waitFor(() => expect(toggle().getAttribute('aria-checked')).toBe('true'))
  await userEvent.click(toggle())
  await waitFor(() => expect(connect()).toBeNull())
  expect(await client.getMcpEnabled()).toBe(false)
})

test('copy puts the address or the command on the clipboard', async () => {
  const { bridge } = await setup()
  await userEvent.click(toggle())
  await userEvent.click(await screen.findByRole('button', { name: 'Copy the command' }))
  expect(bridge.clipboard()).toBe(COMMAND)
  expect(await screen.findByText('Copied')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Copy the address' }))
  expect(bridge.clipboard()).toBe(ADDRESS)
})

test('a switch the backend did not take goes back, with the reason', async () => {
  await setup({ overrides: { setMcpEnabled: async () => { throw new ApiError(500, 'Backend error') } } })
  await waitFor(() => expect(toggle().getAttribute('aria-checked')).toBe('false'))
  await userEvent.click(toggle())
  expect(await screen.findByText(/Could not turn on the MCP server/)).toBeTruthy()
  expect(toggle().getAttribute('aria-checked')).toBe('false')
  expect(connect()).toBeNull()
})

// ── Calendars ────────────────────────────────────────────────────────────────

const WORK = { id: 'c1', kind: 'url' as const, name: 'Work', refreshed_at: new Date(Date.now() - 5 * 60_000).toISOString(), error: null, events: 41 }
const FILE = { id: 'c2', kind: 'file' as const, name: '', refreshed_at: null, error: 'The file is not a calendar', events: 0 }

async function setupCalendars(options: FixtureOptions = {}, bridgeChanges = {}) {
  const result = await setup(options)
  Object.assign(result.bridge, bridgeChanges)
  await screen.findByRole('heading', { name: 'Calendars' })
  return result
}

test('no calendars: the two ways to add one, and nothing read', async () => {
  await setupCalendars()
  expect(await screen.findByText('No calendars yet.')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Add calendar URL' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Add .ics file' })).toBeTruthy()
})

test('each calendar with its events, its last update and its error', async () => {
  await setupCalendars({ calendars: [WORK, FILE] })
  const work = await screen.findByRole('group', { name: 'Work' })
  expect(within(work).getByText('41 events')).toBeTruthy()
  expect(within(work).getByText('Updated 5 min ago')).toBeTruthy()
  const file = screen.getByRole('group', { name: 'Calendar' })
  expect(within(file).getByText('Not updated yet')).toBeTruthy()
  expect(within(file).getByRole('alert').textContent).toBe('Could not update: The file is not a calendar')
  expect(screen.queryByText('No calendars yet.')).toBeNull()
})

test('adding an address goes through Electron and the list follows', async () => {
  const addCalendarUrl = vi.fn()
  const { client } = await setupCalendars({}, { addCalendarUrl })
  addCalendarUrl.mockImplementation(async () => {
    client.setCalendars([WORK])
    return { calendar: WORK }
  })
  await userEvent.click(screen.getByRole('button', { name: 'Add calendar URL' }))
  const dialog = await findDialog('Add a calendar by address')
  await userEvent.type(within(dialog).getByRole('textbox', { name: 'Address' }), 'webcal://calendar.example.com/a.ics')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Add' }))
  expect(addCalendarUrl).toHaveBeenCalledWith('webcal://calendar.example.com/a.ics', undefined)
  expect(await screen.findByRole('group', { name: 'Work' })).toBeTruthy()
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add a calendar by address' })).toBeNull())
})

test('an address refused stays in the dialog with the reason', async () => {
  const addCalendarUrl = vi.fn(async () => ({ error: 'Enter a web address: https, http or webcal' }))
  await setupCalendars({}, { addCalendarUrl })
  await userEvent.click(screen.getByRole('button', { name: 'Add calendar URL' }))
  const dialog = await findDialog('Add a calendar by address')
  await userEvent.type(within(dialog).getByRole('textbox', { name: 'Address' }), 'ftp://x')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Add' }))
  expect(await within(dialog).findByText('Enter a web address: https, http or webcal')).toBeTruthy()
})

test('an empty address is not sent', async () => {
  const addCalendarUrl = vi.fn()
  await setupCalendars({}, { addCalendarUrl })
  await userEvent.click(screen.getByRole('button', { name: 'Add calendar URL' }))
  const dialog = await findDialog('Add a calendar by address')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Add' }))
  expect(await within(dialog).findByText('Enter the address of the calendar')).toBeTruthy()
  expect(addCalendarUrl).not.toHaveBeenCalled()
})

test('a file that is not a calendar is said in a toast', async () => {
  const addCalendarFile = vi.fn(async () => ({ error: 'The file is not a calendar' }))
  await setupCalendars({}, { addCalendarFile })
  await userEvent.click(screen.getByRole('button', { name: 'Add .ics file' }))
  expect(await screen.findByText('Could not add the calendar: The file is not a calendar')).toBeTruthy()
})

test('Refresh asks Electron for that calendar', async () => {
  const refreshCalendars = vi.fn(async () => {})
  await setupCalendars({ calendars: [WORK] }, { refreshCalendars })
  const work = await screen.findByRole('group', { name: 'Work' })
  await userEvent.click(within(work).getByRole('button', { name: 'Refresh' }))
  expect(refreshCalendars).toHaveBeenCalledWith('c1')
})

test('rename through the backend', async () => {
  const { client } = await setupCalendars({ calendars: [WORK] })
  const work = await screen.findByRole('group', { name: 'Work' })
  await userEvent.click(within(work).getByRole('button', { name: 'More for Work' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }))
  const dialog = await findDialog('Rename calendar')
  const field = within(dialog).getByRole('textbox', { name: 'Name' })
  await userEvent.clear(field)
  await userEvent.type(field, 'Team{Enter}')
  expect(await screen.findByRole('group', { name: 'Team' })).toBeTruthy()
  expect((await client.listCalendars())[0].name).toBe('Team')
})

test('remove asks first, then goes through Electron', async () => {
  const removeCalendar = vi.fn(async () => ({}))
  await setupCalendars({ calendars: [WORK] }, { removeCalendar })
  const work = await screen.findByRole('group', { name: 'Work' })
  await userEvent.click(within(work).getByRole('button', { name: 'More for Work' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Remove' }))
  const confirm = await screen.findByRole('alertdialog', { name: 'Remove Work?' })
  expect(removeCalendar).not.toHaveBeenCalled()
  await userEvent.click(within(confirm).getByRole('button', { name: 'Remove' }))
  await waitFor(() => expect(removeCalendar).toHaveBeenCalledWith('c1'))
})

test('a file calendar can take its file again', async () => {
  const replaceCalendarFile = vi.fn(async () => ({ canceled: true as const }))
  await setupCalendars({ calendars: [{ ...FILE, name: 'Conference', error: null }] }, { replaceCalendarFile })
  const row = await screen.findByRole('group', { name: 'Conference' })
  await userEvent.click(within(row).getByRole('button', { name: 'More for Conference' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Replace file' }))
  expect(replaceCalendarFile).toHaveBeenCalledWith('c2')
})
