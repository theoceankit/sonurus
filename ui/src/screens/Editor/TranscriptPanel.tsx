import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  useDeleteSegment, useMarkOpened, useSpeakers, useTranscript, useTranscriptJob, useTranscripts, useUpdateSegmentText, useUpdateTranscriptTitle,
} from '../../api/queries'
import { effectiveSpeaker, type Speaker, type Transcript } from '../../api/types'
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
import type { ExportFormat } from '../../platform/electron-api'
import { useLingering } from '../../presence'
import {
  buildTurns, formatRecordingDate, languageLabel, listBlocks, recordingTitle, speakerMenuRows, talkTimes, titleToSave, transcriptText,
} from './transcript'
import type { NoteQuote } from '../../components/NoteEditor/note-content'
import { copyToClipboard } from './clipboard'
import type { RecordingToDelete } from './DeleteRecordingDialog'
import { selectionQuotes } from './quotes'
import { useKeepRowInPlace } from './useKeepRowInPlace'
import { useTranscriptExport } from './useTranscriptExport'
import { useSpeakerChange } from './useSpeakerChange'
import { TranscriptList, type MenuKey, type TranscriptRows } from './TranscriptList'
import { useTextSelection } from './useTextSelection'
import { useSettingsDialog } from '../Settings/SettingsProvider'
import { useIdentifySpeakersAction } from './identify-speakers'
import { jobHoldsRecording } from '../Queue/queue'
import { TranscribeAgain } from './TranscribeAgainDialog'
import { TranscriptJobNotice } from './TranscriptJobNotice'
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
  // Shows a job of the queue in the centre: the job of this recording.
  onShowJob?: (jobId: string) => void
}

// Nothing shows until there is a recording and it has loaded: a flash of a spinner
// on data from this machine says less than a moment of an empty panel.
export function TranscriptPanel({ transcriptId, playback, onShowAllSpeakers, onDelete, highlight, onQuote, onShowJob }: TranscriptPanelProps) {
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
      onShowJob={onShowJob}
    />
  )
}

type MenuTarget = { anchor: HTMLElement; currentId: string; segmentStarts: readonly number[] }

interface TranscriptViewProps {
  transcript: Transcript
  speakers: Speaker[]
  playback: Playback
  onShowAllSpeakers?: (target: SpeakerMenuTarget) => void
  onDelete?: (recording: RecordingToDelete) => void
  highlight?: KeyStore<string | null>
  onQuote?: (quotes: NoteQuote[]) => void
  onShowJob?: (jobId: string) => void
}

function TranscriptView({ transcript, speakers, playback, onShowAllSpeakers, onDelete, highlight: givenHighlight, onQuote, onShowJob }: TranscriptViewProps) {
  const { id: transcriptId, segments } = transcript
  const listed = useTranscripts().data?.find(item => item.id === transcriptId)
  const { mutate: rename } = useUpdateTranscriptTitle()
  const { mutate: saveText } = useUpdateSegmentText()
  const { mutate: removeSegment } = useDeleteSegment()
  const { change } = useSpeakerChange()
  // A job in the queue replaces the text and speakers: until then they stay as they are.
  // A failed job holds nothing, but stays the recording's one job until retried or deleted.
  const job = useTranscriptJob(transcriptId)
  const locked = jobHoldsRecording(job)
  const identify = useIdentifySpeakersAction(transcript)
  const [againOpen, setAgainOpen] = useState(false)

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
  const deleteRecording = () => onDelete?.({ id: transcriptId, title })
  const copyTranscript = turns.length > 0 ? () => void copyToClipboard(transcriptText(title, turns, transcript.diarized)) : undefined
  const saveTranscript = useTranscriptExport(transcript, title, turns, speakers)
  const exportTranscript = turns.length > 0 ? (format: ExportFormat) => void saveTranscript(format) : undefined
  const settingsDialog = useSettingsDialog()
  const openExportSettings = () => settingsDialog.open('export')

  const { area, scrollRef, bottom } = useScrollEdges()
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
  }), [playing, highlight, editing, menuKey, playback, transcriptId, saveText, removeSegment, keepInPlace, transcript.diarized, locked])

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

  const queueActions = {
    onTranscribeAgain: () => setAgainOpen(true),
    // A recording without speech has nobody to find.
    onIdentifySpeakers: !transcript.diarized && segments.length > 0 ? identify.start : undefined,
    inQueue: job !== null,
  }

  // Scrolling
  const header = useRef<HTMLDivElement>(null)
  const [stuck, setStuck] = useState(false)
  const onScroll = (event: React.UIEvent<HTMLDivElement>) => {
    setStuck(event.currentTarget.scrollTop > (header.current?.offsetHeight ?? 0))
  }

  // Selection
  const content = useRef<HTMLDivElement>(null)
  const isEditing = useCallback(() => editing.get() !== null, [editing])
  const selection = useTextSelection(content, isEditing)
  const selectionBar = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const bar = selectionBar.current
    if (!bar || !selection) return
    const half = bar.offsetWidth / 2
    bar.style.left = `${Math.max(half, Math.min(selection.x, content.current!.clientWidth - half))}px`
  }, [selection])

  return (
    <div className={styles.panel}>
      <div ref={scrollRef} data-transcript-scroll="" className={styles.scroll} onScroll={onScroll}>
        <div ref={content} className={styles.content}>
          <div ref={header}>
            <TranscriptHeader
              title={title}
              date={formatRecordingDate(listed?.created_at)}
              language={languageLabel(transcript.language)}
              onDelete={deleteRecording}
              onCopy={copyTranscript}
              onExport={exportTranscript}
              onExportSettings={openExportSettings}
              {...queueActions}
              onRename={typed => {
                const next = titleToSave(typed, title)
                if (next) rename({ transcriptId, title: next }, { onError: error => toast({ message: `Failed to rename: ${error.message}`, type: 'error' }) })
              }}
            />
          </div>
          {job && <TranscriptJobNotice job={job} onShowJob={onShowJob && (() => onShowJob(job.id))} />}
          {segments.length === 0 && <div className={styles.noSpeech}>No speech in this recording</div>}
          {segments.length > 0 && <TranscriptList turns={blocks} rows={rows} />}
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
              />
            </div>
          )}
        </div>
      </div>
      {stuck && <TranscriptHeader sticky title={title} onDelete={deleteRecording} onCopy={copyTranscript} onExport={exportTranscript} onExportSettings={openExportSettings} {...queueActions} className={styles.sticky} />}
      <TranscribeAgain transcriptId={transcriptId} title={title} open={againOpen} onClose={() => setAgainOpen(false)} />
      <ScrollBar area={area} />
      {bottom && <ScrollFade edge="bottom" />}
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
