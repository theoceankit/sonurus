import type { Meta, StoryObj } from '@storybook/react-vite'
import { NO_MODELS } from '../../api/fixtures/fixture-client'
import { DEFAULT_INSTALLED, fixtureModels } from '../../api/fixtures/models'
import { NOTHING_PICKED, transcribeChoice } from '../../transcribe/choice'
import { ImportDialog, type ImportDialogProps } from './ImportDialog'

const noop = () => {}

const SETTINGS = { transcribeModel: 'large-v3', transcribeModelHistory: ['large-v3'], transcribeLang: 'auto' }
const choiceWith = (installed: readonly string[] | undefined, language = 'auto', brokenInstall = false) => (
  transcribeChoice(installed && fixtureModels(installed, { brokenInstall }), { ...SETTINGS, transcribeLang: language }, NOTHING_PICKED)
)

const meta: Meta<typeof ImportDialog> = {
  title: 'Screens/Home/Import files',
  component: ImportDialog,
  args: {
    open: true,
    preview: true,
    files: [],
    onRename: noop,
    choice: choiceWith(DEFAULT_INSTALLED),
    onModelChange: noop,
    onLanguageChange: noop,
    failure: null,
    importing: false,
    onChooseFiles: noop,
    onRemove: noop,
    onImport: noop,
    onDiarizeChange: noop,
    onClose: noop,
  } satisfies ImportDialogProps,
}
export default meta

type Story = StoryObj<typeof ImportDialog>

const FILES = [
  { name: 'Weekly product sync.m4a', path: '/Users/me/Recordings/Weekly product sync.m4a' },
  { name: 'Customer call, Acme.mp3', path: '/Users/me/Recordings/Customer call, Acme.mp3' },
  { name: 'A very long name of a recording made at the offsite planning session in September.wav', path: '/Users/me/offsite.wav' },
]

export const Empty: Story = {}
// Files are over the zone. Over the rest of the window the zone stays as it is.
export const FilesOverZone: Story = { args: { over: true } }
export const WithFiles: Story = { args: { files: FILES } }
export const FilesOverZoneWithList: Story = { args: { files: FILES, over: true } }
// A file renamed in the list: its title, then its extension.
export const RenamedFile: Story = { args: { files: [{ ...FILES[0], title: 'Weekly sync, 5 October' }, FILES[1]] } }
// A title being edited: the field's frame around the text, which stays where the title was.
const renaming = (name: string): Story => ({
  args: { files: FILES },
  play: async ({ canvasElement }) => {
    canvasElement.ownerDocument.querySelector<HTMLButtonElement>(`button[aria-label="Rename ${name}"]`)!.click()
  },
})
export const RenamingTitle = renaming(FILES[1].name)
export const RenamingLongTitle = renaming(FILES[2].name)
// Until GET /models answers the model waits and Import is off.
export const CheckingModels: Story = { args: { files: FILES, choice: choiceWith(undefined) } }
export const NoWhisperModel: Story = { args: { files: FILES, choice: choiceWith([]) } }
// A broken installation without the diarization model the app ships: the switch is off, with nothing to download.
export const NoDiarizationModel: Story = { args: { files: FILES, choice: choiceWith(['small'], 'auto', true) } }
// The default language needs an alignment model that is not downloaded.
export const NoAlignmentModel: Story = { args: { files: FILES, choice: choiceWith(DEFAULT_INSTALLED, 'ru') } }
export const Importing: Story = { args: { files: FILES, importing: true } }
export const MissingModels: Story = { args: { files: FILES, failure: { message: 'Whisper model "large-v3" is not installed. Download it in Settings.', code: 'whisper_model_missing', settingsSection: 'models' } } }
// A broken installation without the diarization model the app ships: nothing in Settings helps.
export const DiarizationModelMissing: Story = { args: { files: FILES, failure: { message: NO_MODELS, code: 'diarization_model_missing', settingsSection: null } } }
export const FileNotReadable: Story = {
  args: { files: FILES.slice(1), failure: { message: '"Customer call, Acme.mp3" could not be read.', code: 'audio_not_readable', settingsSection: null } },
}
export const BackendNotResponding: Story = { args: { files: FILES, failure: { message: 'The backend is not responding.', code: null, settingsSection: null } } }
// With the scrim, focus trap and the way in, as in the app.
export const Open: Story = { args: { files: FILES, preview: false } }

