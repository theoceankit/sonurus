import type { Meta, StoryObj } from '@storybook/react-vite'
import { useState } from 'react'
import { IconButton } from '../IconButton/IconButton'
import type { ExportChoices } from './export-choices'
import { ExportSheet } from './ExportSheet'
import styles from './ExportSheet.stories.module.css'

const DEFAULTS: ExportChoices = { transcript: true, notes: false, speakers: true, speakerLabel: 'name', timestamps: true, highlights: true }

interface StoryProps {
  choices?: Partial<ExportChoices>
  hasSpeech?: boolean
  hasNote?: boolean
  hasAudio?: boolean
  page?: 'formats' | 'options'
}

// Open from the start; the choices change as in the app, kept in the story.
function Sheet({ choices, hasSpeech = true, hasNote = true, hasAudio = true, page = 'formats' }: StoryProps) {
  const [current, setCurrent] = useState({ ...DEFAULTS, ...choices })
  return (
    <div className={styles.stage}>
      <ExportSheet
        defaultOpen
        initialPage={page}
        trigger={<IconButton icon="export" label="Export" />}
        choices={current}
        onChange={change => setCurrent(before => ({ ...before, ...change }))}
        onExport={() => {}}
        hasAudio={hasAudio}
        onExportAudio={() => {}}
        hasSpeech={hasSpeech}
        hasNote={hasNote}
      />
    </div>
  )
}

const meta: Meta<typeof Sheet> = { component: Sheet, title: 'Components/ExportSheet' }
export default meta

type Story = StoryObj<typeof Sheet>

export const Formats: Story = {}
export const Options: Story = { args: { page: 'options' } }
export const OptionsWithNotes: Story = { args: { page: 'options', choices: { notes: true } } }
// The note alone: the transcript and its options are off.
export const NotesOnly: Story = { args: { page: 'options', choices: { transcript: false, notes: true } } }
// Nothing picked: the formats are off.
export const NothingPicked: Story = { args: { choices: { transcript: false } } }
export const NothingPickedOptions: Story = { args: { page: 'options', choices: { transcript: false } } }
export const NoNote: Story = { args: { page: 'options', hasNote: false } }
// Nothing was said, but a note was written: the note is what a format saves.
export const NoteOnly: Story = { args: { hasSpeech: false } }
// The audio file is gone: Audio is off, the text formats are not.
export const NoAudio: Story = { args: { hasAudio: false } }
// Nothing was said and no note written: only the audio is left to save.
export const AudioOnly: Story = { args: { hasSpeech: false, hasNote: false } }
export const NoSpeech: Story = { args: { page: 'options', hasSpeech: false } }
export const SpeakersByHandle: Story = { args: { page: 'options', choices: { speakerLabel: 'handle' } } }
export const SpeakersOff: Story = { args: { page: 'options', choices: { speakers: false } } }
export const Dark: Story = { globals: { theme: 'dark' } }
export const OptionsDark: Story = { args: { page: 'options' }, globals: { theme: 'dark' } }
