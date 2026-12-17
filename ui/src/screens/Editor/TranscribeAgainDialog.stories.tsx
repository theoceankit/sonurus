import type { Meta, StoryObj } from '@storybook/react-vite'
import { DEFAULT_INSTALLED, fixtureModels } from '../../api/fixtures/models'
import { NOTHING_PICKED, transcribeChoice } from '../../transcribe/choice'
import { TranscribeAgainDialog, type TranscribeAgainDialogProps } from './TranscribeAgainDialog'

const noop = () => {}

const SETTINGS = { transcribeModel: 'large-v3', transcribeModelHistory: ['large-v3'], transcribeLang: 'auto' }

const meta: Meta<typeof TranscribeAgainDialog> = {
  title: 'Screens/Editor/Transcribe again',
  component: TranscribeAgainDialog,
  args: {
    open: true,
    preview: true,
    titles: ['Weekly product sync'],
    choice: transcribeChoice(fixtureModels(DEFAULT_INSTALLED), SETTINGS, NOTHING_PICKED),
    onModelChange: noop,
    onLanguageChange: noop,
    onDiarizeChange: noop,
    failure: null,
    sending: false,
    onConfirm: noop,
    onClose: noop,
  } satisfies TranscribeAgainDialogProps,
}
export default meta

type Story = StoryObj<typeof TranscribeAgainDialog>

// From More in the header, or the menu of one recording in the sidebar.
export const OneRecording: Story = {}

// From the menu of recordings selected in the sidebar: the same settings for all.
export const SeveralRecordings: Story = { args: { titles: ['Design review', 'Weekly product sync', 'Call with Mark'] } }

// Paragraphs corrected by hand are counted: they go with the old transcript.
export const WithCorrections: Story = { args: { edited: 3 } }

export const SeveralWithCorrections: Story = { args: { titles: ['Design review', 'Weekly product sync'], edited: 1 } }

// One of them cannot be queued: none is, and the dialog says which.
export const OneOfThemRefused: Story = {
  args: {
    titles: ['Design review', 'Weekly product sync'],
    failure: { message: 'The audio of "Design review" could not be found.', code: 'audio_not_found', settingsSection: null },
  },
}

export const Sending: Story = { args: { titles: ['Design review', 'Weekly product sync'], sending: true } }
