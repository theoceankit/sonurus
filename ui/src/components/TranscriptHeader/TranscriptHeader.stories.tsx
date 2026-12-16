import type { Meta, StoryObj } from '@storybook/react-vite'
import type { ExportSheetProps } from '../ExportSheet/ExportSheet'
import { MenuAction } from '../Menu/Menu'
import { TranscriptHeader } from './TranscriptHeader'
import styles from './TranscriptHeader.stories.module.css'

const exporting: Omit<ExportSheetProps, 'trigger'> = {
  choices: { transcript: true, notes: false, speakers: true, speakerLabel: 'name', timestamps: true, highlights: true },
  onChange: () => {},
  onExport: () => {},
  hasSpeech: true,
  hasNote: true,
  hasAudio: true,
  onExportAudio: () => {},
}

const meta: Meta<typeof TranscriptHeader> = {
  component: TranscriptHeader,
  args: { title: 'Weekly product sync', date: '4 Oct 2026, 02:33', language: 'English', onRename: () => {}, onDelete: () => {}, onCopy: () => {}, onTogglePin: () => {}, exporting },
  decorators: [Story => <div className={styles.panel}><Story /></div>],
}
export default meta

type Story = StoryObj<typeof TranscriptHeader>

export const Default: Story = {}
export const Sticky: Story = { args: { sticky: true } }
// In Pinned: the button is Unpin, pressed.
export const Pinned: Story = { args: { pinned: true } }
export const PinnedSticky: Story = { args: { pinned: true, sticky: true } }
// No recording to pin, as for a new file in the queue.
export const NothingToPin: Story = { args: { onTogglePin: undefined } }
// A recording transcribed again: the step of its job and how long it has run.
export const StickyWithJob: Story = {
  args: { sticky: true, inQueue: true, status: <span className={styles.stickyStatus}>Transcribing audio… 1m 12s</span> },
}
export const Renaming: Story = { args: { initialRenaming: true } }
export const NoLanguage: Story = { args: { language: undefined } }
export const LongTitle: Story = { args: { title: 'Quarterly planning with the whole product team, the partners from the Acme account and everyone else who could come' } }
export const LongTitleSticky: Story = { args: { ...LongTitle.args, sticky: true } }
// No speech in the recording: nothing to copy or export.
export const NothingToCopy: Story = { args: { onCopy: undefined, exporting: undefined } }
export const NothingToCopySticky: Story = { args: { onCopy: undefined, exporting: undefined, sticky: true } }
// Export open, as a click on it leaves it.
export const ExportOpen: Story = { args: { exporting: { ...exporting, defaultOpen: true } } }
export const ExportOpenSticky: Story = { args: { exporting: { ...exporting, defaultOpen: true }, sticky: true } }
// No speech but a note: Copy transcript is off, Export saves the note.
export const NoteOnly: Story = { args: { onCopy: undefined, exporting: { ...exporting, hasSpeech: false } } }
// More holds Transcribe again; for a recording without speakers, Identify speakers too.
export const WithTranscribeAgain: Story = { args: { onTranscribeAgain: () => {} } }
export const WithoutSpeakers: Story = { args: { onTranscribeAgain: () => {}, onIdentifySpeakers: () => {} } }
// The recording has a job in the queue: both are off.
export const InQueue: Story = { args: { onTranscribeAgain: () => {}, onIdentifySpeakers: () => {}, inQueue: true } }
// The job of the recording in the queue: its items first in More.
export const WithJobMenu: Story = {
  args: {
    onTranscribeAgain: () => {},
    inQueue: true,
    jobMenu: <>
      <MenuAction icon="edit" onSelect={() => {}}>Transcription settings</MenuAction>
      <MenuAction icon="close" onSelect={() => {}}>Remove from queue</MenuAction>
    </>,
  },
}
// A new file in the queue: no transcript yet, so nothing to copy, export, rename or
// delete as a recording; More holds the job's items alone.
export const NewFileInQueue: Story = {
  args: {
    onRename: undefined,
    onDelete: undefined,
    onCopy: undefined,
    exporting: undefined,
    jobMenu: <>
      <MenuAction icon="edit" onSelect={() => {}}>Transcription settings</MenuAction>
      <MenuAction icon="close" onSelect={() => {}}>Remove from queue</MenuAction>
    </>,
  },
}

const EVENT = {
  calendar_id: 'work', calendar_name: 'Work', uid: 'sync', title: 'Weekly product sync',
  start: new Date(2026, 9, 4, 2, 30).toISOString(), end: new Date(2026, 9, 4, 3, 15).toISOString(),
  organizer: { name: 'Anna Kim', email: 'anna@example.com' },
  attendees: [{ name: 'Anna Kim', email: 'anna@example.com' }, { name: 'Mark Novak', email: 'mark@example.com' }],
}
const eventHandlers = { onLinkEvent: () => {}, onChangeEvent: () => {}, onUnlinkEvent: () => {} }

// A recording without a calendar event: Link to event by the date.
export const LinkToEvent: Story = { args: { event: null, ...eventHandlers } }
// A recording linked to a calendar event: its title by the date.
export const WithEvent: Story = { args: { event: EVENT, ...eventHandlers } }
// An event with a title too long for the row.
export const WithLongEvent: Story = {
  args: { event: { ...EVENT, title: 'Quarterly planning with the whole product team and the partners from the Acme account' }, ...eventHandlers },
}
