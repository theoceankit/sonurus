import { useEffect, useState } from 'react'
import { useModels, useTranscribeAgain } from '../../api/queries'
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
  title: string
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
export function TranscribeAgainDialog({
  open, title, choice, onModelChange, onLanguageChange, onDiarizeChange, failure, sending, onConfirm, onClose, onOpenSettings, onExited, preview,
}: TranscribeAgainDialogProps) {
  const ready = !choice.checking && !choice.blocked
  return (
    <Modal open={open} preview={preview} onExited={onExited} onOpenChange={next => { if (!next) onClose() }}>
      <ModalHeader title={`Transcribe "${title}" again`} />
      <ModalBody>
        <Stack gap={3}>
          <TranscribeFields choice={choice} onModelChange={onModelChange} onLanguageChange={onLanguageChange} onDiarizeChange={onDiarizeChange} onOpenSettings={onOpenSettings} disabled={sending} />
          <p className={styles.warning}>
            The new transcript replaces the text and speakers of this recording, with your edits, speaker changes, highlights and comments. The title and the note stay.
          </p>
          <MissingModelNotice choice={choice} onOpenSettings={onOpenSettings} />
          {failure && <RefusalNote refusal={failure} onOpenSettings={onOpenSettings} />}
        </Stack>
      </ModalBody>
      <ModalFooter confirm={{ children: 'Transcribe again', disabled: !ready, loading: sending, onClick: onConfirm }} />
    </Modal>
  )
}

interface TranscribeAgainProps {
  transcriptId: number
  title: string
  open: boolean
  onClose: () => void
}

// The dialog with its state: the defaults of Settings until the user picks, read again
// at each opening, and the job sent to the queue on Transcribe again.
export function TranscribeAgain({ transcriptId, title, open, onClose }: TranscribeAgainProps) {
  const models = useModels()
  const { refetch: refetchModels } = models
  const transcribeAgain = useTranscribeAgain()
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
      await transcribeAgain.mutateAsync({ transcriptId, whisperModel: choice.model, language: apiLanguage(choice.language), diarize: choice.diarize })
      onClose()
    } catch (error) {
      setFailure(refusalOf(error))
    }
  }

  return (
    <TranscribeAgainDialog
      open={open}
      title={title}
      choice={choice}
      onModelChange={model => pick({ model })}
      onLanguageChange={language => pick({ language })}
      onDiarizeChange={diarize => pick({ diarize })}
      failure={failure}
      sending={transcribeAgain.isPending}
      onConfirm={() => void confirm()}
      onClose={onClose}
      onOpenSettings={section => settingsDialog.open(section)}
    />
  )
}
