import { useEffect, useMemo, useRef, useState } from 'react'
import { useCreateSpeaker, useDeleteSpeaker, useHandleSuggestion, useMergeSpeaker, useQueue, useSetSpeakerPhoto, useSpeakers, useUpdateSpeaker } from '../../api/queries'
import type { Speaker } from '../../api/types'
import { Button } from '../../components/Button/Button'
import { Candidate } from '../../components/Candidate/Candidate'
import { ChooseSpeakerModal, type ChooseSpeakerList } from '../../components/ChooseSpeakerModal/ChooseSpeakerModal'
import type { IconName } from '../../components/Icon/icon-names'
import { MenuItem } from '../../components/MenuItem/MenuItem'
import { Modal } from '../../components/Modal/Modal'
import { ModalBody } from '../../components/ModalBody/ModalBody'
import { ModalFooter } from '../../components/ModalFooter/ModalFooter'
import { ModalHeader } from '../../components/ModalHeader/ModalHeader'
import { NewSpeakerModal } from '../../components/NewSpeakerModal/NewSpeakerModal'
import { ScrollBar } from '../../components/ScrollBar/ScrollBar'
import { ScrollFade, useScrollEdges } from '../../components/ScrollFade/ScrollFade'
import { SearchField } from '../../components/SearchField/SearchField'
import { SectionHeader } from '../../components/SectionHeader/SectionHeader'
import { toast } from '../../components/Toast/toast-store'
import type { Playback } from '../../media/playback'
import { useSamplePlayback } from '../../media/sample-playback'
import { formatDuration } from '../../media/timeline'
import { markNotImplemented } from '../../not-implemented'
import { useLingering } from '../../presence'
import { speakerColor } from '../../styles/speaker-colors'
import { hasSpeakerNamed, leastUsedColorIndex } from '../Editor/new-speaker'
import { dismissUndoToastsOf } from '../Editor/speaker-undo-toasts'
import { DeleteSpeakerDialog } from './DeleteSpeakerDialog'
import { DiscardChangesDialog } from './DiscardChangesDialog'
import { MergeSpeakerDialog } from './MergeSpeakerDialog'
import { handleProblem, isHandleRefusal } from './handles'
import { emailProblem, isEmailRefusal } from './emails'
import { SpeakerCard } from './SpeakerCard'
import {
  categoryCounts, deleteBlockReason, draftChanges, draftDirty, duplicateNameIds, filterSpeakers, inCategory, speakerAfter, speakerDisplayName,
  speakerDraft, speakerUsage, type SpeakerDraft, type SpeakersCategory,
} from './speakers'
import styles from './SpeakersDialog.module.css'

const CATEGORIES: { id: SpeakersCategory; label: string; icon: IconName }[] = [
  { id: 'all', label: 'All speakers', icon: 'speakers' },
  { id: 'named', label: 'Recognized', icon: 'check' },
  { id: 'unnamed', label: 'Unnamed', icon: 'speaker-unknown' },
]

export interface SpeakersDialogProps {
  open: boolean
  onClose: () => void
  onExited?: () => void
  // Opens a recording in the Editor; the window closes first.
  onOpenRecording: (id: number) => void
  // The Editor's player: a voice sample pauses it.
  playback: Playback
  // For a story: a speaker open, a category, a search, the window in place.
  initialSpeakerId?: string | null
  initialCategory?: SpeakersCategory
  initialQuery?: string
  preview?: boolean
}

// Who a speaker can be merged into: everyone else, by the categories of the window.
function mergeTargets(speakers: readonly Speaker[], from: Speaker, query: string, category: SpeakersCategory): ChooseSpeakerList<SpeakersCategory> {
  const others = speakers.filter(speaker => speaker.id !== from.id)
  const rows = filterSpeakers(others, query, category).map(speaker => ({
    id: speaker.id,
    name: speakerDisplayName(speaker),
    unnamed: !speaker.name,
    handle: speaker.handle,
    colorIndex: speaker.color_index,
    photo: speaker.photo_url,
    usage: speakerUsage(speaker).recordings,
  }))
  const label = CATEGORIES.find(item => item.id === category)!.label
  return { counts: categoryCounts(others), sections: rows.length ? [{ title: label, rows }] : [] }
}

function SpeakerList({ speakers, query, category, onOpen }: { speakers: Speaker[]; query: string; category: SpeakersCategory; onOpen: (id: string) => void }) {
  const { area, scrollRef, bottom } = useScrollEdges()
  const duplicates = useMemo(() => duplicateNameIds(speakers), [speakers])
  const shown = filterSpeakers(speakers, query, category)
  const typed = query.trim()
  return (
    <div className={styles.listArea}>
      <div ref={scrollRef} className={styles.list} aria-label="Speakers">
        {shown.map(speaker => {
          const usage = speakerUsage(speaker)
          return (
            <Candidate
              key={speaker.id}
              speaker={speaker.name ? { name: speaker.name, color: speakerColor(speaker.color_index), photo: speaker.photo_url } : { kind: 'unknown', name: speakerDisplayName(speaker) }}
              handle={speaker.handle}
              badge={duplicates.has(speaker.id) ? 'same name' : undefined}
              usage={usage.recordings}
              time={usage.time === null ? undefined : formatDuration(usage.time)}
              onClick={() => onOpen(speaker.id)}
            />
          )
        })}
        {shown.length === 0 && (
          <SectionHeader title={
            speakers.length === 0 ? 'No speakers yet. They appear here after a transcription, or add one with New speaker.'
              : typed ? `No speakers match "${typed}"`
                : 'No speakers here yet'
          } />
        )}
      </div>
      <ScrollBar area={area} />
      {bottom && <ScrollFade edge="bottom" surface="raised" />}
    </div>
  )
}

// Everyone the app knows, by category, and one of them at a time in place of the list.
// A card's name and colour are saved with Save; leaving a card with edits asks first.
export function SpeakersDialog({
  open, onClose, onExited, onOpenRecording, playback, initialSpeakerId = null, initialCategory = 'all', initialQuery = '', preview,
}: SpeakersDialogProps) {
  const speakers = useSpeakers()
  const queue = useQueue()
  const sample = useSamplePlayback(playback)
  const [category, setCategory] = useState<SpeakersCategory>(initialCategory)
  const [query, setQuery] = useState(initialQuery)
  const [openId, setOpenId] = useState<string | null>(initialSpeakerId)
  const [toDelete, setToDelete] = useState<Speaker | null>(null)
  const deleting = useLingering(toDelete)
  const { mutateAsync: remove, isPending: removing } = useDeleteSpeaker()
  // Merge: first who into (the window to choose), then the question.
  const [mergeFrom, setMergeFrom] = useState<Speaker | null>(null)
  const choosing = useLingering(mergeFrom)
  const [mergeInto, setMergeInto] = useState<{ from: Speaker; into: Speaker } | null>(null)
  const confirmingMerge = useLingering(mergeInto)
  const { mutateAsync: merge, isPending: merging } = useMergeSpeaker()
  const cancelEdit = useRef<() => boolean>(() => false)
  const [edited, setEdited] = useState<SpeakerDraft | null>(null)
  const [saveError, setSaveError] = useState<string>()
  const [handleError, setHandleError] = useState<string>()
  const [emailError, setEmailError] = useState<string>()
  const { mutateAsync: update, isPending: saving } = useUpdateSpeaker()
  // Where to go once the edits are discarded.
  const [leaving, setLeaving] = useState<{ go: () => void } | null>(null)
  const asking = useLingering(leaving)
  // New speaker, over the window: a new object for each opening, and the name as
  // typed there, for the handle it brings.
  const [creating, setCreating] = useState<object | null>(null)
  const newSpeaker = useLingering(creating)
  const [typedName, setTypedName] = useState('')
  const suggestedHandle = useHandleSuggestion(typedName, undefined, creating !== null).data
  const { mutateAsync: create } = useCreateSpeaker()
  const { mutateAsync: setPhoto } = useSetSpeakerPhoto()

  const rows = speakers.data ?? []
  const current = rows.find(speaker => speaker.id === openId) ?? null
  const counts = categoryCounts(rows)
  const blocked = deleteBlockReason(queue.data)
  const draft = current ? (edited?.id === current.id ? edited : speakerDraft(current)) : null
  const dirty = Boolean(current && draft && draftDirty(draft, current))
  const changes = current && draft ? draftChanges(draft, current) : null
  // A handle that is not one, or is another speaker's, is not sent.
  const handleIssue = current && draft?.handle ? handleProblem(draft.handle, rows.filter(speaker => speaker.id !== current.id)) : undefined
  // Nor is an email typed that is not one, or another speaker's.
  const emailIssue = current && draft?.email.trim() ? emailProblem(draft.email, rows.filter(speaker => speaker.id !== current.id)) : undefined

  const revert = () => {
    setEdited(null)
    setSaveError(undefined)
    setHandleError(undefined)
    setEmailError(undefined)
  }
  // Leaving a card with edits asks first; without them it just goes.
  const leave = (go: () => void) => {
    if (!dirty) return go()
    setLeaving({ go })
  }
  const save = async () => {
    if (!current || !changes || handleIssue || emailIssue || saving) return
    try {
      // Resolves once the speakers are read again, so the card shows what was saved.
      await update({ speakerId: current.id, update: changes })
      revert()
    } catch (error) {
      const text = (error as Error).message
      if (isHandleRefusal(error)) setHandleError(text)
      else if (isEmailRefusal(error)) setEmailError(text)
      else if (changes.name) setSaveError(text)
      else toast({ message: `Could not save: ${text}`, type: 'error' })
    }
  }

  const createSpeaker = async (name: string, colorIndex: number, handle?: string, photo?: Blob) => {
    // A refusal stays in New speaker, which says it.
    const created = await create({ name, color_index: colorIndex, ...(handle ? { handle } : {}) })
    // The speaker is there whatever happens to the photo: a failed one is only said.
    if (photo) {
      setPhoto({ speakerId: created.id, photo }).catch((error: Error) => {
        toast({ message: `The photo was not saved: ${error.message}`, type: 'error' })
      })
    }
    if (category === 'unnamed') setCategory('all')
    setOpenId(created.id)
    setCreating(null)
  }

  // A speaker that went (deleted here or elsewhere, or all data reset) leaves the list.
  useEffect(() => {
    if (openId !== null && speakers.data && !current) setOpenId(null)
  }, [openId, speakers.data, current])

  // Edits belong to the card they were made in.
  useEffect(() => { revert() }, [openId])

  // A sample stops with the speaker it belongs to, and with the window.
  useEffect(() => { sample.stop() }, [sample, openId, open])

  const confirmDelete = async () => {
    const speaker = toDelete!
    // Who comes next is who was next when the delete was asked for.
    const next = speakerAfter(filterSpeakers(rows, query, category).map(row => row.id), speaker.id)
    try {
      await remove(speaker.id)
      setOpenId(next)
      toast({ message: speaker.name ? `Deleted "${speaker.name}".` : 'Deleted the speaker.' })
    } catch (error) {
      toast({ message: `Could not delete: ${(error as Error).message}`, type: 'error' })
    }
    setToDelete(null)
  }

  const chooseMergeTarget = (id: string) => {
    const into = rows.find(speaker => speaker.id === id)
    if (!into || !mergeFrom) return
    setMergeInto({ from: mergeFrom, into })
    setMergeFrom(null)
  }

  const confirmMerge = async () => {
    const { from, into } = mergeInto!
    try {
      const { speaker } = await merge({ speakerId: from.id, intoId: into.id })
      // An Undo from before would give segments back to a speaker who is gone.
      dismissUndoToastsOf(from.id)
      if (!inCategory(speaker, category)) setCategory('all')
      setOpenId(speaker.id)
      toast({ message: `Merged ${from.name ? `"${from.name}"` : 'the speaker'} into ${speaker.name ? `"${speaker.name}"` : 'Unnamed speaker'}.` })
    } catch (error) {
      toast({ message: `Could not merge: ${(error as Error).message}`, type: 'error' })
    }
    setMergeInto(null)
  }

  return (
    <>
      <Modal
        size="large"
        open={open}
        onExited={onExited}
        preview={preview}
        onOpenChange={next => {
          // Escape in the name field takes back the edits first.
          if (!next && !cancelEdit.current()) leave(onClose)
        }}
      >
        <ModalHeader title="Speakers" />
        <ModalBody className={styles.body}>
          <nav aria-label="Categories" className={styles.rail}>
            {CATEGORIES.map(({ id, label, icon }) => (
              <MenuItem
                key={id}
                icon={icon}
                meta={speakers.data ? String(counts[id]) : undefined}
                current={category === id}
                onClick={() => leave(() => {
                  setCategory(id)
                  setOpenId(null)
                })}
              >
                {label}
              </MenuItem>
            ))}
            <MenuItem icon="clock" {...markNotImplemented('speakers.recently-added')}>Recently added</MenuItem>
          </nav>
          <div className={styles.pane}>
            {current && draft ? (
              <SpeakerCard
                key={current.id}
                speaker={current}
                others={rows.filter(speaker => speaker.id !== current.id)}
                sample={sample}
                draft={draft}
                dirty={dirty}
                saving={saving}
                saveError={saveError}
                handleError={handleError}
                emailError={emailError}
                onDraftChange={next => {
                  setEdited(next)
                  setSaveError(undefined)
                  setHandleError(undefined)
                  setEmailError(undefined)
                }}
                onSave={() => void save()}
                onRevert={revert}
                deleteBlocked={blocked}
                cancelEdit={cancelEdit}
                onBack={() => leave(() => setOpenId(null))}
                onOpenRecording={id => leave(() => {
                  onClose()
                  onOpenRecording(id)
                })}
                onDelete={() => setToDelete(current)}
                onMerge={() => leave(() => setMergeFrom(current))}
              />
            ) : (
              <>
                <SearchField data-modal-start placeholder="Search speakers" aria-label="Search speakers" value={query} onValueChange={setQuery} />
                {speakers.isPending && <SectionHeader title="Loading speakers" />}
                {speakers.isError && !speakers.data && (
                  <SectionHeader title="Could not load the speakers" action={<Button variant="ghost" size="small" onClick={() => void speakers.refetch()}>Retry</Button>} />
                )}
                {speakers.data && <SpeakerList speakers={rows} query={query} category={category} onOpen={setOpenId} />}
              </>
            )}
          </div>
        </ModalBody>
        <ModalFooter
          leading={<Button variant="ghost" icon="add" onClick={() => leave(() => {
            setTypedName('')
            setCreating({})
          })}>New speaker</Button>}
          cancel={current ? { children: 'Cancel', disabled: !dirty || saving, onClick: revert } : null}
          confirm={current ? { children: 'Save', disabled: !changes || !!handleIssue || !!emailIssue, loading: saving, onClick: () => void save() } : undefined}
        />
      </Modal>
      {asking.value && (
        <DiscardChangesDialog
          key={asking.key}
          open={asking.open}
          onDiscard={() => {
            const { go } = asking.value!
            setLeaving(null)
            revert()
            go()
          }}
          onClose={() => setLeaving(null)}
          onExited={asking.exited}
        />
      )}
      {newSpeaker.value && (
        <NewSpeakerModal
          key={newSpeaker.key}
          purpose="create"
          open={newSpeaker.open}
          initialColorIndex={leastUsedColorIndex(rows)}
          isNameTaken={name => hasSpeakerNamed(rows, name)}
          suggestedHandle={suggestedHandle}
          onNameChange={setTypedName}
          checkHandle={handle => handleProblem(handle, rows)}
          onCreate={createSpeaker}
          onClose={() => setCreating(null)}
          onExited={newSpeaker.exited}
        />
      )}
      {choosing.value && (
        <ChooseSpeakerModal<SpeakersCategory>
          key={choosing.key}
          open={choosing.open}
          title={`Merge ${choosing.value.name ? `"${choosing.value.name}"` : 'Unnamed speaker'} into another speaker`}
          confirmLabel="Merge"
          categories={CATEGORIES}
          list={(text, kind) => mergeTargets(rows, choosing.value!, text, kind)}
          onAssign={chooseMergeTarget}
          onClose={() => setMergeFrom(null)}
          onExited={choosing.exited}
        />
      )}
      {confirmingMerge.value && (
        <MergeSpeakerDialog
          key={confirmingMerge.key}
          from={confirmingMerge.value.from}
          into={confirmingMerge.value.into}
          open={confirmingMerge.open}
          busy={merging}
          onConfirm={() => void confirmMerge()}
          onClose={() => setMergeInto(null)}
          onExited={confirmingMerge.exited}
        />
      )}
      {deleting.value && (
        <DeleteSpeakerDialog
          key={deleting.key}
          speaker={deleting.value}
          open={deleting.open}
          busy={removing}
          onConfirm={() => void confirmDelete()}
          onClose={() => setToDelete(null)}
          onExited={deleting.exited}
        />
      )}
    </>
  )
}
