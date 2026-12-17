import { useEffect, useState } from 'react'
import { useModels, useTranscribeAgain, useTranscripts } from '../../api/queries'
import { Modal } from '../../components/Modal/Modal'
import { ModalBody } from '../../components/ModalBody/ModalBody'
import { ModalFooter } from '../../components/ModalFooter/ModalFooter'
import { ModalHeader } from '../../components/ModalHeader/ModalHeader'
import { Stack } from '../../components/Stack/Stack'
import { readTranscribeSettings, type TranscribeSettings } from '../../platform/transcribe-defaults'
import { NOTHING_PICKED, transcribeChoice, type Picked, type TranscribeChoice } from '../../transcribe/choice'
import { apiLanguage } from '../../transcribe/languages'
import { refusalOf, type Refusal } from '../../transcribe/refusals'
import { RefusalNote } from '../../transcribe/RefusalNote'
import { MissingModelNotice, TranscribeFields } from '../Home/TranscribeFields'
import { useSettingsDialog } from '../Settings/SettingsProvider'
import styles from './TranscribeAgainDialog.module.css'

type SettingsSection = 'models' | 'alignment'

export interface TranscribeAgainDialogProps {
  open: boolean
  // The titles of the recordings: one, or several selected in the sidebar.
  titles: string[]
  // How many paragraphs of them the user corrected by hand, text or speaker. Corrections
  // made before the app kept them are not counted, so none is never said.
  edited?: number
  choice: TranscribeChoice
  onModelChange: (model: string) => void
  onLanguageChange: (language: string) => void
  onDiarizeChange: (diarize: boolean) => void
  failure: Refusal | null
  sending: boolean
  onConfirm: () => void
  onClose: () => void
  onOpenSettings?: (section: SettingsSection) => void
  onExited?: () => void
  // Drawn in place, for a board of states.
  preview?: boolean
}

// The model, language and speakers of a recording transcribed again, as for a new one,
// and what goes: the text with its corrections and highlights. The title and the note stay.
// Several recordings get the same settings.
export function TranscribeAgainDialog({
  open, titles, edited = 0, choice, onModelChange, onLanguageChange, onDiarizeChange, failure, sending, onConfirm, onClose, onOpenSettings, onExited, preview,
}: TranscribeAgainDialogProps) {
  const ready = !choice.checking && !choice.blocked
  return (
    <Modal open={open} preview={preview} onExited={onExited} onOpenChange={next => { if (!next) onClose() }}>
      <ModalHeader title={titles.length === 1 ? `Transcribe "${titles[0]}" again` : `Transcribe ${titles.length} recordings again`} />
      <ModalBody>
        <Stack gap={3}>
          <TranscribeFields choice={choice} onModelChange={onModelChange} onLanguageChange={onLanguageChange} onDiarizeChange={onDiarizeChange} onOpenSettings={onOpenSettings} disabled={sending} />
          <p className={styles.warning}>
            {titles.length === 1
              ? `The new transcript replaces the text and speakers of this recording, with ${corrections(edited)}, highlights and comments. The title and the note stay.`
              : `The new transcripts replace the text and speakers of these recordings, with ${corrections(edited)}, highlights and comments. The titles and the notes stay.`}
          </p>
          <MissingModelNotice choice={choice} onOpenSettings={onOpenSettings} />
          {failure && <RefusalNote refusal={failure} onOpenSettings={onOpenSettings} />}
        </Stack>
      </ModalBody>
      <ModalFooter confirm={{ children: 'Transcribe again', disabled: !ready, loading: sending, onClick: onConfirm }} />
    </Modal>
  )
}

function corrections(edited: number) {
  if (edited === 0) return 'your edits, speaker changes'
  return `your edits and speaker changes in ${edited} ${edited === 1 ? 'paragraph' : 'paragraphs'}`
}

interface TranscribeAgainProps {
  // In the order their jobs go into the queue.
  recordings: { id: number; title: string }[]
  open: boolean
  onClose: () => void
  onExited?: () => void
}

// The dialog with its state: the defaults of Settings until the user picks, read again
// at each opening, and the job sent to the queue on Transcribe again.
export function TranscribeAgain({ recordings, open, onClose, onExited }: TranscribeAgainProps) {
  const models = useModels()
  const { refetch: refetchModels } = models
  const transcribeAgain = useTranscribeAgain()
  const list = useTranscripts().data
  const ids = new Set(recordings.map(recording => recording.id))
  const edited = (list ?? []).reduce((sum, item) => sum + (ids.has(item.id) ? item.edited_segments : 0), 0)
  const settingsDialog = useSettingsDialog()
  const [settings, setSettings] = useState<TranscribeSettings | null>(null)
  const [picked, setPicked] = useState<Picked>(NOTHING_PICKED)
  const [failure, setFailure] = useState<Refusal | null>(null)

  useEffect(() => {
    if (!open) return
    let current = true
    setPicked(NOTHING_PICKED)
    setFailure(null)
    void refetchModels()
    void readTranscribeSettings().then(read => { if (current) setSettings(read) })
    return () => { current = false }
  }, [open, refetchModels])

  const choice = transcribeChoice(models.data, settings, picked)
  const pick = (next: Partial<Picked>) => {
    setPicked(current => ({ ...current, ...next }))
    setFailure(null)
  }

  const confirm = async () => {
    if (transcribeAgain.isPending || choice.checking || choice.blocked) return
    try {
      await transcribeAgain.mutateAsync({ transcriptIds: recordings.map(recording => recording.id), whisperModel: choice.model, language: apiLanguage(choice.language), diarize: choice.diarize })
      onClose()
    } catch (error) {
      setFailure(refusalOf(error))
    }
  }

  return (
    <TranscribeAgainDialog
      open={open}
      titles={recordings.map(recording => recording.title)}
      edited={edited}
      choice={choice}
      onModelChange={model => pick({ model })}
      onLanguageChange={language => pick({ language })}
      onDiarizeChange={diarize => pick({ diarize })}
      failure={failure}
      sending={transcribeAgain.isPending}
      onConfirm={() => void confirm()}
      onClose={onClose}
      onExited={onExited}
      onOpenSettings={section => settingsDialog.open(section)}
    />
  )
}
