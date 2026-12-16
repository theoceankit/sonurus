import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  useAddHighlight, useDeleteHighlight, useDeleteSegment, useHighlightComment, useHighlights, useMarkOpened, useNote, useRemoveHighlightWords, useSpeakers, useTranscript,
  useJobText, useQueue, useTranscriptJob, useTranscripts, useUpdateSegmentText, useUpdateTranscriptTitle, useSetPinned,
} from '../../api/queries'
import { effectiveSpeaker, type Highlight, type HighlightPoint, type Speaker, type Transcript } from '../../api/types'
import { touchesHighlight, wordIndex } from '../../api/highlight-words'
import { HighlightCard } from '../../components/HighlightCard/HighlightCard'
import { PartialTranscript } from '../../components/PartialTranscript/PartialTranscript'
import { Button } from '../../components/Button/Button'
import { ScrollFade, useScrollEdges } from '../../components/ScrollFade/ScrollFade'
import { SpeakerMenu } from '../../components/SpeakerMenu/SpeakerMenu'
import { Stack } from '../../components/Stack/Stack'
import { toast } from '../../components/Toast/toast-store'
import { ScrollBar } from '../../components/ScrollBar/ScrollBar'
import { TextSelectionBar } from '../../components/TextSelectionBar/TextSelectionBar'
import { TranscriptHeader } from '../../components/TranscriptHeader/TranscriptHeader'
import { createKeyStore, useActiveSegment, type KeyStore } from '../../media/active-segment'
import type { Playback } from '../../media/playback'
import { DEFAULT_SETTINGS, settingsStore, useSettings } from '../../platform/settings'
import { useLingering } from '../../presence'
import {
  buildTurns, formatRecordingDate, languageLabel, listBlocks, recordingTitle, speakerMenuRows, talkTimes, titleToSave, transcriptText,
} from './transcript'
import { isEmptyNote, type NoteQuote } from '../../components/NoteEditor/note-content'
import type { ExportSheetProps } from '../../components/ExportSheet/ExportSheet'
import { copyToClipboard } from './clipboard'
import type { RecordingToDelete } from './DeleteRecordingDialog'
import { selectionQuotes } from './quotes'
import { createMarksStore, paragraphMarks, selectionWords } from './highlight-selection'
import { useKeepRowInPlace } from './useKeepRowInPlace'
import { useRecordingEvent } from './useRecordingEvent'
import { useAudioExport, useTranscriptExport } from './useTranscriptExport'
import { exportChoices, exportSettingsPatch } from './export-settings'
import { useSpeakerChange } from './useSpeakerChange'
import { TranscriptList, type MenuKey, type TranscriptRows } from './TranscriptList'
import { useTextSelection } from './useTextSelection'
import { useIdentifySpeakersAction } from './identify-speakers'
import { jobHoldsRecording } from '../Queue/queue'
import { useJobControls } from '../Queue/job-controls'
import { JobStatus } from '../Queue/JobStatus'
import { JobStep } from '../Queue/JobStep'
import { TRANSCRIBING_STEP } from '../Queue/progress'
import { useStickToBottom } from '../Queue/stick-to-bottom'
import { TranscribeAgain } from './TranscribeAgainDialog'
import { cx } from '../../styles/cx'
import { IconButton } from '../../components/IconButton/IconButton'
import { InspectorActions } from '../../components/Inspector/inspector-actions'
import { Tooltip, TooltipGroup } from '../../components/Tooltip/Tooltip'
import { SWAP_LABEL } from '../../components/NotesPanel/swap'
import styles from './TranscriptPanel.module.css'

export interface SpeakerMenuTarget {
  currentId: string
  segmentStarts: readonly number[]
}

interface TranscriptPanelProps {
  transcriptId: number | null
  playback: Playback
  // Opens the list of all speakers for this turn or paragraph.
  onShowAllSpeakers?: (target: SpeakerMenuTarget) => void
  onDelete?: (recording: RecordingToDelete) => void
  // The speaker under the pointer in the inspector: their turns are marked.
  highlight?: KeyStore<string | null>
  // Quote on the selection bar; without it there is none.
  onQuote?: (quotes: NoteQuote[]) => void
  // In the centre, or in the right panel with the note in the centre: there it has no
  // header, and the button that swaps the two back stands in the row of the tabs.
  placement?: 'centre' | 'side'
  onSwap?: () => void
}

// Nothing shows until there is a recording and it has loaded: a flash of a spinner
// on data from this machine says less than a moment of an empty panel.
export function TranscriptPanel({ transcriptId, playback, onShowAllSpeakers, onDelete, highlight, onQuote, placement = 'centre', onSwap }: TranscriptPanelProps) {
  const transcript = useTranscript(transcriptId)
  const speakers = useSpeakers()
  useMarkOpened(transcriptId, transcript.isSuccess)

  if (transcriptId === null) return null
  if ((transcript.isError && !transcript.data) || (speakers.isError && !speakers.data)) {
    return (
      <Stack gap={2} align="start" padding={6}>
        <span className={styles.message}>Could not load this recording</span>
        <Button
          variant="secondary"
          size="small"
          onClick={() => {
            if (transcript.isError) transcript.refetch()
            if (speakers.isError) speakers.refetch()
          }}
        >
          Retry
        </Button>
      </Stack>
    )
  }
  if (!transcript.data || !speakers.data) return null
  return (
    <TranscriptView
      key={transcriptId}
      transcript={transcript.data}
      speakers={speakers.data}
      playback={playback}
      onShowAllSpeakers={onShowAllSpeakers}
      onDelete={onDelete}
      highlight={highlight}
      onQuote={onQuote}
      placement={placement}
      onSwap={onSwap}
    />
  )
}

type MenuTarget = { anchor: HTMLElement; currentId: string; segmentStarts: readonly number[] }
// The card of a highlight: by the piece clicked, or with the field of the comment after Comment.
type CardTarget = { id: number; anchor: HTMLElement; editing: boolean }

const NO_HIGHLIGHTS: Highlight[] = []

// The last piece of a highlight in the list, where Comment opens its card.
const lastPiece = (list: Element | null | undefined, id: number) =>
  [...(list?.querySelectorAll<HTMLElement>(`[data-highlight-id="${id}"]`) ?? [])].at(-1)
// How long Comment waits for the new highlight to be drawn: about two seconds at 60 Hz.
const COMMENT_WAIT_FRAMES = 120

interface TranscriptViewProps {
  transcript: Transcript
  speakers: Speaker[]
  playback: Playback
  onShowAllSpeakers?: (target: SpeakerMenuTarget) => void
  onDelete?: (recording: RecordingToDelete) => void
  highlight?: KeyStore<string | null>
  onQuote?: (quotes: NoteQuote[]) => void
  placement: 'centre' | 'side'
  onSwap?: () => void
}

function TranscriptView({ transcript, speakers, playback, onShowAllSpeakers, onDelete, highlight: givenHighlight, onQuote, placement, onSwap }: TranscriptViewProps) {
  const { id: transcriptId, segments } = transcript
  const listed = useTranscripts().data?.find(item => item.id === transcriptId)
  const { mutate: rename } = useUpdateTranscriptTitle()
  const { mutate: setPinned } = useSetPinned()
  // Pin or Unpin, once the recording is in the list.
  const isPinned = listed?.pinned != null
  const pin = listed ? {
    pinned: isPinned,
    onTogglePin: () => setPinned({ transcriptIds: [transcriptId], pinned: !isPinned }, {
      onError: error => toast({ message: `Could not ${isPinned ? 'unpin' : 'pin'}: ${error.message}`, type: 'error' }),
    }),
  } : {}
  const { mutate: saveText } = useUpdateSegmentText()
  const { mutate: removeSegment } = useDeleteSegment()
  const { change } = useSpeakerChange()
  // A job in the queue replaces the text and speakers: until then they stay as they are.
  // A failed job holds nothing, but stays the recording's one job until retried or deleted.
  const job = useTranscriptJob(transcriptId)
  const locked = jobHoldsRecording(job)
  const identify = useIdentifySpeakersAction(transcript)
  // Transcribed again: the new text as it comes stands in for the current version,
  // which stays until the new one is saved.
  const queue = useQueue().data
  const again = job?.kind === 'transcribe_again' && queue?.running_job_id === job.id
  const newText = useJobText(again ? job.id : null)
  // The job's status and its one action under the header, its other items in More,
  // as for a new file in the queue. The bar at the top says what the running job is doing.
  const jobControls = useJobControls(job)
  const jobStatus = jobControls.status?.status === 'running'
    ? <JobStep step={jobControls.status.statusText} elapsed={jobControls.status.elapsed ?? null} />
    : undefined
  const [againOpen, setAgainOpen] = useState(false)

  // Highlights
  const highlights = useHighlights(transcriptId).data ?? NO_HIGHLIGHTS
  const { mutate: addHighlight, mutateAsync: addHighlightNow } = useAddHighlight()
  const { mutate: removeHighlightWords } = useRemoveHighlightWords()
  const { mutate: setComment } = useHighlightComment()
  const { mutate: deleteHighlight } = useDeleteHighlight()
  const [marks] = useState(() => createMarksStore())
  const [openHighlight] = useState(() => createKeyStore<number | null>(null))
  const [cardTarget, setCard] = useState<CardTarget | null>(null)
  const lingeringCard = useLingering(cardTarget)
  const card = lingeringCard.value
  const words = useMemo(() => wordIndex(segments), [segments])
  useLayoutEffect(() => marks.set(paragraphMarks(segments, highlights)), [marks, segments, highlights])
  const cardHighlight = card ? highlights.find(highlight => highlight.id === card.id) : undefined
  const closeCard = useCallback(() => {
    openHighlight.set(null)
    setCard(null)
  }, [openHighlight])
  // A highlight gone, by Remove highlight or an edit of its words, takes its card along.
  useEffect(() => {
    if (cardTarget && !highlights.some(highlight => highlight.id === cardTarget.id)) closeCard()
  }, [cardTarget, highlights, closeCard])
  const failed = (what: string) => ({ onError: (error: Error) => toast({ message: `Failed to ${what}: ${error.message}`, type: 'error' }) })

  const playing = useActiveSegment(playback, segments)
  const [editing] = useState(() => createKeyStore<number | null>(null))
  const [menuKey] = useState(() => createKeyStore<MenuKey>(null))
  const [ownHighlight] = useState(() => createKeyStore<string | null>(null))
  const highlight = givenHighlight ?? ownHighlight
  const [menuTarget, setMenu] = useState<MenuTarget | null>(null)
  const lingeringMenu = useLingering(menuTarget)
  const menu = lingeringMenu.value

  const turns = useMemo(() => buildTurns(segments, speakers), [segments, speakers])
  const blocks = useMemo(() => listBlocks(turns, transcript.diarized), [turns, transcript.diarized])
  const times = useMemo(() => talkTimes(segments), [segments])
  const title = recordingTitle(transcript, listed?.title)
  const recordingEvent = useRecordingEvent(transcriptId, transcript.event ?? null, listed)
  const deleteRecording = () => onDelete?.({ id: transcriptId, title })
  const copyTranscript = turns.length > 0 ? () => void copyToClipboard(transcriptText(title, turns, transcript.diarized)) : undefined
  const saveTranscript = useTranscriptExport(transcript, title, turns, speakers)
  const saveAudio = useAudioExport(transcriptId, title)
  // Export saves the transcript, the note or both, and the audio on its own: with none
  // of them there is nothing to save.
  const settings = useSettings() ?? DEFAULT_SETTINGS
  const hasNote = !isEmptyNote(useNote(transcriptId).data?.content)
  const hasSpeech = turns.length > 0
  // As getAudioUrl() decides, without making the fixtures' test audio. A file gone
  // from the disk is told by the export.
  const hasAudio = Boolean(transcript.audio_path)
  const exporting: Omit<ExportSheetProps, 'trigger'> | undefined = hasSpeech || hasNote || hasAudio ? {
    choices: exportChoices(settings),
    onChange: change => void settingsStore().patch(exportSettingsPatch(change)),
    onExport: format => void saveTranscript(format),
    hasAudio,
    onExportAudio: () => void saveAudio(),
    hasSpeech,
    hasNote,
  } : undefined

  const { area, scrollRef, bottom } = useScrollEdges()
  useStickToBottom(again ? area : null)
  const keepInPlace = useKeepRowInPlace(area, segments)

  const rows = useMemo<TranscriptRows>(() => ({
    playing,
    highlight,
    playback,
    editing,
    menu: menuKey,
    seek: start => playback.seek(start),
    play: start => {
      if (playback.getState().status !== 'ready') return
      playback.seek(start)
      if (playback.getState().paused) playback.toggle()
    },
    copy: copyToClipboard,
    save: (segmentStart, text) => saveText({ transcriptId, segmentStart, text }, {
      onError: error => toast({ message: `Failed to save edit: ${error.message}`, type: 'error' }),
    }),
    remove: segmentStart => removeSegment({ transcriptId, segmentStart }, {
      onError: error => toast({ message: `Failed to delete segment: ${error.message}`, type: 'error' }),
    }),
    openTurnMenu: (anchor, turn) => {
      // The name that opened the menu closes it again, the way a menu button does.
      if (menuKey.get() === `turn:${turn.start}`) {
        menuKey.set(null)
        setMenu(null)
        return
      }
      menuKey.set(`turn:${turn.start}`)
      keepInPlace(turn.start)
      setMenu({ anchor, currentId: turn.speaker.id, segmentStarts: turn.segments.map(segment => segment.start) })
    },
    openSegmentMenu: (anchor, segment) => {
      menuKey.set(`segment:${segment.start}`)
      keepInPlace(segment.start)
      setMenu({ anchor, currentId: effectiveSpeaker(segment), segmentStarts: [segment.start] })
    },
    diarized: transcript.diarized,
    locked,
    marks,
    openHighlight,
    openHighlightCard: (id, anchor) => {
      openHighlight.set(id)
      setCard({ id, anchor, editing: false })
    },
  }), [playing, highlight, editing, menuKey, playback, transcriptId, saveText, removeSegment, keepInPlace, transcript.diarized, locked, marks, openHighlight])

  const closeMenu = () => {
    menuKey.set(null)
    setMenu(null)
  }

  // A job that starts takes away an edit or a speaker menu left open.
  useEffect(() => {
    if (!locked) return
    editing.set(null)
    menuKey.set(null)
    setMenu(null)
  }, [locked, editing, menuKey])

  // An edit of a paragraph takes the place of the piece a card stands by.
  useEffect(() => editing.subscribe(() => { if (editing.get() !== null) closeCard() }), [editing, closeCard])

  const queueActions = {
    onTranscribeAgain: () => setAgainOpen(true),
    // A recording without speech has nobody to find.
    onIdentifySpeakers: !transcript.diarized && segments.length > 0 ? identify.start : undefined,
    inQueue: job !== null,
    jobMenu: jobControls.menu,
  }

  // Scrolling
  const header = useRef<HTMLDivElement>(null)
  const [stuck, setStuck] = useState(false)
  const side = placement === 'side'
  const onScroll = (event: React.UIEvent<HTMLDivElement>) => {
    if (!side) setStuck(event.currentTarget.scrollTop > (header.current?.offsetHeight ?? 0))
  }

  // Selection
  const content = useRef<HTMLDivElement>(null)
  const isEditing = useCallback(() => editing.get() !== null, [editing])
  const selection = useTextSelection(content, isEditing)
  const listNode = () => content.current?.querySelector('[data-transcript-list]')
  // The words of the selection as the bar appears, whole: Highlight acts on them.
  const selected = useMemo(() => {
    const chosen = window.getSelection()
    const list = listNode()
    if (!selection || !chosen || chosen.rangeCount === 0 || !list) return null
    const found = selectionWords(chosen.getRangeAt(0), list)
    if (!found) return null
    const a = words.at(found.from)
    const b = words.at(found.to)
    return a === null || b === null ? null : { ...found, touches: touchesHighlight(a, b, highlights, words) }
  }, [selection, words, highlights])
  const highlightWords = (from: HighlightPoint, to: HighlightPoint) => {
    window.getSelection()?.removeAllRanges()
    addHighlight({ transcriptId, from, to }, failed('highlight'))
  }
  // Highlights the words, then opens the field of the comment at the last piece. The new
  // list reaches the paragraphs some frames after the answer, more of them under load:
  // the card waits for the piece, and a highlight gone meanwhile opens nothing.
  const commentWords = (from: HighlightPoint, to: HighlightPoint) => {
    window.getSelection()?.removeAllRanges()
    addHighlightNow({ transcriptId, from, to }).then(({ id }) => {
      let frames = 0
      const open = () => {
        const piece = lastPiece(listNode(), id)
        if (piece) {
          openHighlight.set(id)
          setCard({ id, anchor: piece, editing: true })
        } else if (++frames < COMMENT_WAIT_FRAMES) requestAnimationFrame(open)
      }
      requestAnimationFrame(open)
    }, failed('highlight').onError)
  }
  const selectionBar = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const bar = selectionBar.current
    if (!bar || !selection) return
    const half = bar.offsetWidth / 2
    bar.style.left = `${Math.max(half, Math.min(selection.x, content.current!.clientWidth - half))}px`
  }, [selection])

  return (
    <div className={cx(styles.panel, side && styles.side)}>
      {side && <SwapInTabRow onSwap={onSwap} />}
      <div ref={scrollRef} data-transcript-scroll="" className={styles.scroll} onScroll={onScroll}>
        <div ref={content} className={styles.content}>
          {!side && <div ref={header}>
            <TranscriptHeader
              title={title}
              date={formatRecordingDate(listed?.created_at)}
              language={languageLabel(transcript.language)}
              onDelete={deleteRecording}
              onCopy={copyTranscript}
              exporting={exporting}
              {...pin}
              {...recordingEvent.header}
              {...queueActions}
              onRename={typed => {
                const next = titleToSave(typed, title)
                if (next) rename({ transcriptId, title: next }, { onError: error => toast({ message: `Failed to rename: ${error.message}`, type: 'error' }) })
              }}
            />
          </div>}
          {jobControls.status && <JobStatus {...jobControls.status} />}
          {again && <PartialTranscript pieces={newText} pending={queue.step === TRANSCRIBING_STEP} className={styles.partial} />}
          {!again && segments.length === 0 && <div className={styles.noSpeech}>No speech in this recording</div>}
          {!again && segments.length > 0 && <TranscriptList turns={blocks} rows={rows} />}
          {selection && (
            <div
              ref={selectionBar}
              className={styles.selectionBar}
              style={{ left: selection.x, top: selection.y }}
              onMouseDown={event => event.preventDefault()}
            >
              <TextSelectionBar
                onCopy={() => {
                  const chosen = window.getSelection()
                  void copyToClipboard(chosen?.toString() ?? '')
                  chosen?.removeAllRanges()
                }}
                onQuote={onQuote && (() => {
                  const chosen = window.getSelection()
                  const list = content.current?.querySelector('[data-transcript-list]')
                  if (!chosen || chosen.rangeCount === 0 || !list) return
                  onQuote(selectionQuotes(chosen.getRangeAt(0), list, id => {
                    if (!transcript.diarized) return undefined
                    const speaker = turns.find(turn => turn.speaker.id === id)?.speaker
                    return { kind: 'speaker', id, label: speaker?.name ?? id }
                  }))
                  chosen.removeAllRanges()
                })}
                highlight={selected ? {
                  touches: selected.touches,
                  disabled: locked,
                  onHighlight: () => highlightWords(selected.from, selected.to),
                  onRemove: () => {
                    window.getSelection()?.removeAllRanges()
                    removeHighlightWords({ transcriptId, from: selected.from, to: selected.to }, failed('remove highlight'))
                  },
                  onComment: () => commentWords(selected.from, selected.to),
                } : undefined}
              />
            </div>
          )}
        </div>
      </div>
      {stuck && !side && <TranscriptHeader sticky title={title} status={jobStatus} onDelete={deleteRecording} onCopy={copyTranscript} exporting={exporting} {...pin} {...queueActions} className={styles.sticky} />}
      <TranscribeAgain recordings={[{ id: transcriptId, title }]} open={againOpen} onClose={() => setAgainOpen(false)} />
      {recordingEvent.modal}
      {jobControls.dialogs}
      <ScrollBar area={area} />
      {bottom && <ScrollFade edge="bottom" />}
      {card && (
        <HighlightCard
          key={lingeringCard.key}
          open={lingeringCard.open}
          onExited={lingeringCard.exited}
          anchor={card.anchor}
          comment={cardHighlight?.comment ?? null}
          editing={card.editing}
          readOnly={locked}
          onSaveComment={comment => setComment({ transcriptId, highlightId: card.id, comment }, failed('save comment'))}
          onDeleteComment={() => setComment({ transcriptId, highlightId: card.id, comment: null }, failed('delete comment'))}
          onRemoveHighlight={() => {
            deleteHighlight({ transcriptId, highlightId: card.id }, failed('remove highlight'))
            closeCard()
          }}
          onClose={closeCard}
        />
      )}
      {menu && (
        <SpeakerMenu
          key={lingeringMenu.key}
          open={lingeringMenu.open}
          onExited={lingeringMenu.exited}
          anchor={menu.anchor}
          allSpeakers={speakers.filter(speaker => speaker.name).length}
          rows={query => {
            const found = speakerMenuRows(speakers, times, menu.currentId, query)
            return {
              section: found.section,
              rows: found.rows.map(({ speaker, current, time, usage }) => ({
                id: speaker.id, name: speaker.name!, colorIndex: speaker.color_index, photo: speaker.photo_url, current, time, usage,
              })),
            }
          }}
          onSelect={speakerId => {
            change({ transcriptId, fromSpeakerId: menu.currentId, segmentStarts: menu.segmentStarts, target: { id: speakerId } }).catch((error: Error) => {
              toast({ message: `Failed to change speaker: ${error.message}`, type: 'error' })
            })
            closeMenu()
          }}
          onShowAll={() => {
            onShowAllSpeakers?.({ currentId: menu.currentId, segmentStarts: menu.segmentStarts })
            closeMenu()
            // A window opens over it, and the focus belongs there at once.
            lingeringMenu.drop()
          }}
          onClose={closeMenu}
        />
      )}
    </div>
  )
}

// Swap transcript and notes, in the row of the tabs of the right panel, as the note
// puts its buttons there in the Notes tab.
function SwapInTabRow({ onSwap }: { onSwap?: () => void }) {
  const tabRow = useContext(InspectorActions)
  if (!tabRow || !onSwap) return null
  return createPortal(
    <TooltipGroup group={tabRow.tooltips}>
      <Tooltip text={SWAP_LABEL} placement="below">
        <IconButton icon="swap" size="small" label={SWAP_LABEL} onClick={onSwap} />
      </Tooltip>
    </TooltipGroup>,
    tabRow.element,
  )
}
