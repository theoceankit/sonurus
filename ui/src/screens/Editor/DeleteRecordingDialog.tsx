import { useDeleteTranscripts, useTranscripts } from '../../api/queries'
import { Modal } from '../../components/Modal/Modal'
import { ModalBody } from '../../components/ModalBody/ModalBody'
import { ModalFooter } from '../../components/ModalFooter/ModalFooter'
import { ModalHeader } from '../../components/ModalHeader/ModalHeader'
import { toast } from '../../components/Toast/toast-store'
import { deleteRecordingPrompt, deleteRecordingsPrompt } from './recordings'

export interface RecordingToDelete {
  id: number
  title: string
}

interface DeleteRecordingDialogProps {
  // One recording, or several selected in the sidebar: one question for all of them.
  recordings: RecordingToDelete[]
  open: boolean
  onDeleted: (ids: number[]) => void
  onClose: () => void
  onExited: () => void
}

export function DeleteRecordingDialog({ recordings, open, onDeleted, onClose, onExited }: DeleteRecordingDialogProps) {
  const { mutateAsync: remove, isPending } = useDeleteTranscripts()
  const listed = useTranscripts().data
  const ids = recordings.map(recording => recording.id)
  const anyNote = listed?.some(item => ids.includes(item.id) && item.has_note) ?? false
  const one = recordings.length === 1 ? recordings[0] : null

  const confirm = async () => {
    try {
      await remove(ids)
      onDeleted(ids)
      toast({ message: one ? `Deleted "${one.title}".` : `Deleted ${recordings.length} recordings.` })
    } catch (error) {
      toast({ message: `Could not delete: ${(error as Error).message}`, type: 'error' })
    }
    onClose()
  }

  const prompt = one ? deleteRecordingPrompt(one.title, anyNote) : deleteRecordingsPrompt(recordings.length, anyNote)
  return (
    <Modal type="danger" open={open} onExited={onExited} onOpenChange={next => { if (!next) onClose() }}>
      <ModalHeader title={prompt.title} />
      <ModalBody><div>{prompt.body}<br />{prompt.warning}</div></ModalBody>
      <ModalFooter confirm={{ children: 'Delete', loading: isPending, onClick: () => void confirm() }} />
    </Modal>
  )
}
