import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps, type FocusEvent, type ReactNode, type RefObject } from 'react'
import { useApi } from '../../api/ApiProvider'
import type { SpeakerTarget } from '../../api/client'
import { useBackendConnected, useConfirmPossibleMatch, useSpeakerCandidates, useSpeakers, useTranscript, useTranscriptJob, useWaveform } from '../../api/queries'
import { jobHoldsRecording } from '../Queue/queue'
import { effectiveSpeaker, type Speaker, type SpeakerCandidates, type Transcript } from '../../api/types'
import { avatarOf } from '../../components/Avatar/Avatar'
import { AvatarStack } from '../../components/AvatarStack/AvatarStack'
import { Button } from '../../components/Button/Button'
import { Collapse } from '../../components/Collapse/Collapse'
import { Inspector, type InspectorReview } from '../../components/Inspector/Inspector'
import { Reveal } from '../../components/Reveal/Reveal'
import { ReviewCard } from '../../components/ReviewCard/ReviewCard'
import { invitedMarks, inviteesOf, matchInvitees } from './invitees'
import { SpeakerRow, type SpeakerRowProps } from '../../components/SpeakerRow/SpeakerRow'
import { TalkTime } from '../../components/TalkTime/TalkTime'
import { toast } from '../../components/Toast/toast-store'
import { returnFocus } from '../../components/Tooltip/Tooltip'
import { BAR_COUNT } from '../../components/Waveform/bars'
import { createKeyStore, useIsKey, useKey, type KeyStore } from '../../media/active-segment'
import { useClipPlayback, useClipState } from '../../media/clip-playback'
import type { Playback } from '../../media/playback'
import { formatDuration } from '../../media/timeline'
import { firstSegmentOf, pendingReview, rowSlots, speakerRows, splitRows, talkTotal, type SpeakerRowData } from './inspector'
import { createHoverIntent, type HoverIntent } from './hover-intent'
import styles from './InspectorPanel.module.css'
import { closeReview, openReview, resumeReview, reviewView, selectSpeaker, skipSpeaker } from './review-queue'
import type { SpeakerRequest } from './SpeakerDialogs'
import { useSpeakerChange } from './useSpeakerChange'
import { useIdentifySpeakersAction } from './identify-speakers'

const MAX_STACK = 3

export interface InspectorPanelProps {
  transcriptId: number | null
  playback: Playback
  // A hidden panel stays mounted to keep its review, and falls silent.
  open?: boolean
  onClose?: () => void
  onChooseSpeaker?: (request: SpeakerRequest) => void
  // For a story: the speaker a board shows.
  initialSpeakerId?: string
  // The speaker under the pointer or the keyboard here, for the transcript and the
  // player to show too.
  highlight?: KeyStore<string | null>
  // The Notes tab and which tab shows (EditorNotes); without them Notes is still to come.
  notes?: ReactNode
  // The transcript, with the note in the centre: its tab takes the place of Notes.
  transcriptTab?: ReactNode
  tab?: string
  onTabChange?: (tab: string) => void
}

// Nothing shows until the recording has loaded, as in the transcript.
export function InspectorPanel({ transcriptId, playback, open = true, onClose, onChooseSpeaker, initialSpeakerId, highlight, notes, transcriptTab, tab, onTabChange }: InspectorPanelProps) {
  const tabs = { notes, transcript: transcriptTab, tab, onTabChange }
  const transcript = useTranscript(transcriptId)
  const speakers = useSpeakers()
  const diarized = transcript.data?.diarized !== false
  const held = jobHoldsRecording(useTranscriptJob(transcriptId))
  const candidates = useSpeakerCandidates(diarized && !held ? transcriptId : null)

  if (transcriptId === null) return <Inspector onClose={onClose} {...tabs} />
  // The job replaces the speakers: until it is done they stay as they are.
  if (held) {
    return <Inspector onClose={onClose} {...tabs}><span className={styles.message}>Speakers can be changed once the recording leaves the queue</span></Inspector>
  }
  if (!diarized) {
    return (
      <Inspector onClose={onClose} {...tabs}>
        {transcript.data ? <NoSpeakers transcript={transcript.data} /> : <span className={styles.message}>Speakers were not identified</span>}
      </Inspector>
    )
  }
  if ((transcript.isError && !transcript.data) || (speakers.isError && !speakers.data)) {
    return (
      <Inspector onClose={onClose} {...tabs}>
        <div className={styles.message}>
          <span>Could not load the speakers</span>
          <Button
            variant="secondary"
            size="small"
            onClick={() => {
              if (transcript.isError) void transcript.refetch()
              if (speakers.isError) void speakers.refetch()
            }}
          >
            Retry
          </Button>
        </div>
      </Inspector>
    )
  }
  if (!transcript.data || !speakers.data || candidates.isPending) return <Inspector onClose={onClose} {...tabs} />

  return (
    <InspectorView
      key={transcriptId}
      transcript={transcript.data}
      speakers={speakers.data}
      // The card works without them: search and new speaker stay.
      candidates={candidates.data ?? {}}
      playback={playback}
      open={open}
      onClose={onClose}
      onChooseSpeaker={onChooseSpeaker}
      initialSpeakerId={initialSpeakerId}
      highlight={highlight}
      notes={notes}
      transcriptTab={transcriptTab}
      tab={tab}
      onTabChange={onTabChange}
    />
  )
}

// A recording transcribed without speakers: who spoke can be found, its text kept.
function NoSpeakers({ transcript }: { transcript: Transcript }) {
  const identify = useIdentifySpeakersAction(transcript)
  const hasSpeech = transcript.segments.length > 0
  return (
    <div className={styles.message}>
      <span>Speakers were not identified</span>
      {hasSpeech && (
        <>
          <Button variant="secondary" size="small" icon="speakers" disabled={!!identify.missing} loading={identify.pending} onClick={identify.start}>
            Identify speakers
          </Button>
          {identify.missing && (
            <>
              <span>{identify.missing.message}</span>
              {identify.missing.section && <Button variant="ghost" size="small" icon="settings" onClick={identify.openSettings}>Download in Settings</Button>}
            </>
          )}
        </>
      )}
    </div>
  )
}

interface InspectorViewProps extends Omit<InspectorPanelProps, 'transcriptId'> {
  transcript: Transcript
  speakers: Speaker[]
  candidates: SpeakerCandidates
}

function InspectorView({ transcript, speakers, candidates, playback, open, onClose, onChooseSpeaker, initialSpeakerId, highlight: givenHighlight, notes, transcriptTab, tab, onTabChange }: InspectorViewProps) {
  const api = useApi()
  const { id: transcriptId, segments } = transcript
  const { change, busy } = useSpeakerChange()
  const { mutateAsync: setConfirmed, isPending: confirming } = useConfirmPossibleMatch()
  const clip = useClipPlayback(playback, api.getAudioUrl(transcript), useBackendConnected())
  const clipState = useClipState(clip)

  const rows = useMemo(() => speakerRows(segments, speakers), [segments, speakers])
  // Who was invited to the event of the recording; the voices keep their order.
  const invited = useMemo(() => invitedMarks(matchInvitees(inviteesOf(transcript.event), speakers)), [transcript.event, speakers])
  // A possible match stays one until it is confirmed: the backend keeps that.
  const pending = useMemo(() => {
    const matches = Object.keys(candidates).filter(id => candidates[id].possible_match)
    return pendingReview(segments, speakers, matches)
  }, [segments, speakers, candidates])

  const [review, setReview] = useState(() => openReview(pending, initialSpeakerId))
  const view = reviewView(review, pending)
  const { currentId, mode } = view
  // Opened by hand, the list stays open until the room changes.
  const [rowsBox, setRowsBox] = useState<HTMLElement | null>(null)
  const slots = useRowSlots(rowsBox)
  const [showAll, setShowAll] = useState(false)
  const [openedIn, setOpenedIn] = useState(slots)
  if (openedIn !== slots) {
    setOpenedIn(slots)
    setShowAll(false)
  }
  const [picked, setPicked] = useState<{ speakerId: string; candidateId: string | null } | null>(null)
  const cardRef = useRef<HTMLElement>(null)
  const land = useFocusAfterReview(pending, cardRef, rowsBox)

  useEffect(() => { clip.stop() }, [clip, currentId, mode, open])

  const [ownHighlight] = useState(() => createKeyStore<string | null>(null))
  const highlight = givenHighlight ?? ownHighlight
  const intent = useMemo(() => createHoverIntent(highlight), [highlight])
  useEffect(() => () => intent.cancel(), [intent])
  const { visible, hidden } = splitRows(rows, mode === 'on' ? currentId : null, slots ?? null)
  const collapsible = hidden.length > 0
  useClearedHighlight(highlight, intent, rows, [showAll, mode, open, slots])

  const answer = currentId ? candidates[currentId] : undefined
  const [clipBars, setClipBars] = useState(BAR_COUNT.small)
  const clipLevels = useWaveform(answer?.clip ? transcriptId : null, {
    bars: clipBars, start: answer?.clip?.start ?? 0, end: answer?.clip?.end ?? 0,
  }).data
  const current = rows.find(row => row.id === currentId)
  const isPossibleMatch = current?.kind === 'named'
  const selectedId = picked?.speakerId === currentId
    ? picked.candidateId
    : isPossibleMatch ? answer?.candidates.find(candidate => candidate.suggested)?.speaker_id ?? null : null

  // All segments of a voice. Rejects if it fails: whoever asked says so in its own place.
  // From the card, the focus goes on once the voice has left the review.
  const assignVoice = async (speakerId: string, target: SpeakerTarget, fromCard = false) => {
    const segmentStarts = segments.filter(segment => effectiveSpeaker(segment) === speakerId).map(segment => segment.start)
    const reviewed = pending.includes(speakerId)
    const to = await change({ transcriptId, fromSpeakerId: speakerId, segmentStarts, target }, () => {
      if (reviewed) setReview(state => selectSpeaker(state, speakerId))
    })
    if (fromCard && reviewed) land(speakerId, to)
    // An undo brings the card back with nothing chosen, like any other.
    setPicked(null)
  }

  // The possible match is who they are: nothing moves, they only leave the review.
  // Undo works from another recording too, as with an assignment.
  const confirmMatch = async (speakerId: string) => {
    await setConfirmed({ transcriptId, speakerId, confirmed: true })
    land(speakerId, speakerId)
    setPicked(null)
    toast({
      message: `Confirmed as ${speakers.find(speaker => speaker.id === speakerId)?.name}`,
      action: {
        label: 'Undo',
        onClick: () => {
          setConfirmed({ transcriptId, speakerId, confirmed: false })
            .then(() => setReview(state => selectSpeaker(state, speakerId)), (error: Error) => {
              toast({ message: `Failed to undo: ${error.message}`, type: 'error' })
            })
        },
      },
    })
  }

  const assignPicked = () => {
    if (!currentId || !selectedId) return
    if (isPossibleMatch && selectedId === currentId) {
      confirmMatch(currentId).catch((error: Error) => {
        toast({ message: `Failed to confirm the speaker: ${error.message}`, type: 'error' })
      })
      return
    }
    assignVoice(currentId, { id: selectedId }, true).catch((error: Error) => {
      toast({ message: `Failed to assign the speaker: ${error.message}`, type: 'error' })
    })
  }

  const ask = (speakerId: string, start: SpeakerRequest['start'], preselected: string | null = null, fromCard = false) => {
    onChooseSpeaker?.({ transcriptId, speakerId, start, preselected, onAssign: target => assignVoice(speakerId, target, fromCard) })
  }

  const renderRow = (row: SpeakerRowData) => {
    const key = `row:${row.id}`
    const first = firstSegmentOf(segments, row.id)
    const leave = () => intent.leave(row.id)
    return (
      <HighlightedRow
        key={row.id}
        highlight={highlight}
        data-speaker-row={row.id}
        speaker={row}
        time={row.time}
        onPointerEnter={() => intent.enter(row.id)}
        onPointerLeave={leave}
        onFocus={() => intent.focus(row.id)}
        onBlur={(event: FocusEvent) => { if (!event.currentTarget.contains(event.relatedTarget)) leave() }}
        selected={mode === 'on' && row.id === currentId}
        onSelect={pending.includes(row.id) ? () => setReview(state => selectSpeaker(state, row.id)) : undefined}
        onPlay={row.kind === 'unassigned' || !first ? undefined : () => clip.toggle(key, first.start, first.end)}
        playing={clipState.key === key && clipState.playing}
        playDisabled={!clipState.ready}
        onAssign={() => ask(row.id, 'choose')}
      />
    )
  }

  const dock: InspectorReview = mode === 'off'
    ? { mode }
    : mode === 'collapsed'
      ? { mode, left: view.left, onResume: () => setReview(state => resumeReview(state, pending)) }
      : {
          mode,
          counter: `${view.position} of ${view.total}`,
          card: current && (
            <ReviewCard
              key={current.id}
              ref={cardRef}
              speaker={current}
              possibleMatch={isPossibleMatch}
              initialTextExpanded={isPossibleMatch}
              clip={answer?.clip && {
                duration: formatDuration(answer.clip.end - answer.clip.start),
                text: answer.clip.text,
                playing: clipState.key === `clip:${current.id}` && clipState.playing,
                progress: clipState.key === `clip:${current.id}` ? clipState.progress : 0,
                disabled: !clipState.ready,
                heights: clipLevels,
                onBarCount: setClipBars,
                onToggle: () => clip.toggle(`clip:${current.id}`, answer.clip!.start, answer.clip!.end),
              }}
              candidates={(answer?.candidates ?? []).map(candidate => ({
                id: candidate.speaker_id,
                name: candidate.name,
                colorIndex: speakers.find(speaker => speaker.id === candidate.speaker_id)?.color_index ?? 0,
                photo: speakers.find(speaker => speaker.id === candidate.speaker_id)?.photo_url,
                score: candidate.score,
                suggested: candidate.suggested,
                invited: invited.get(candidate.speaker_id),
              }))}
              selectedId={selectedId}
              busy={busy || confirming}
              onSelect={id => setPicked({ speakerId: current.id, candidateId: id === selectedId ? null : id })}
              onMore={() => ask(current.id, 'choose', selectedId, true)}
              onNewSpeaker={() => ask(current.id, 'new', null, true)}
              onSkip={() => setReview(state => skipSpeaker(state, pending))}
              onAssign={assignPicked}
              onClose={() => setReview(closeReview)}
            />
          ),
        }

  const showMore = collapsible && (
    <ShowMoreRow
      highlight={highlight}
      hiddenIds={showAll ? [] : hidden.map(row => row.id)}
      count={hidden.length}
      expanded={showAll}
      onToggle={() => setShowAll(all => !all)}
      stack={<AvatarStack speakers={hidden.map(row => ({ id: row.id, ...avatarOf(row) }))} max={MAX_STACK} />}
    />
  )

  return (
    <Inspector review={dock} onClose={onClose} notes={notes} transcript={transcriptTab} tab={tab} onTabChange={onTabChange}>
      {rows.length === 0
        ? <span className={styles.message}>No speakers</span>
        : (
          <>
            <HighlightedTalkTime highlight={highlight} intent={intent} total={formatDuration(talkTotal(rows))} segments={rows} />
            <div ref={setRowsBox} className={styles.rows}>
              {/* Rows fold away and come back as the room changes; the speakers
                  shown stay where they are when the rest open under them. They
                  wait for the first measure, so that nothing folds on opening. */}
              {slots !== undefined && rows.map(row => (
                <Reveal key={row.id} open={visible.includes(row)}>
                  <div className={styles.row}>{renderRow(row)}</div>
                </Reveal>
              ))}
              {slots !== undefined && collapsible && (
                <Collapse open={showAll}>
                  {hidden.map(row => <div key={row.id} className={styles.row}>{renderRow(row)}</div>)}
                </Collapse>
              )}
              {slots !== undefined && showMore}
            </div>
          </>
        )}
    </Inspector>
  )
}

// How long the focus may wait for a window over the panel to give it up.
const LANDING_FRAMES = 120

// The control that had the focus goes with the card once a voice leaves the review,
// and a window opened from the card gives the focus back to nothing. It goes on to the
// next card, on its first choice, or with the review over to the row of the speaker
// the voice went to, or to Show N more when that row is behind it. Only focus left
// with nothing takes it: what the person moved it to in the meantime keeps it.
function useFocusAfterReview(pending: readonly string[], card: RefObject<HTMLElement | null>, rows: HTMLElement | null) {
  const [landing, setLanding] = useState<{ from: string; to: string } | null>(null)
  const target = useRef<(to: string) => HTMLElement | null>(() => null)
  target.current = to => {
    // The last card stays a moment on its way out, inert.
    if (card.current?.isConnected && !card.current.closest('[inert]')) return card.current.querySelector<HTMLElement>('[data-review-choice]')
    const row = rows?.querySelector(`[data-speaker-row="${CSS.escape(to)}"]`)
    if (row && !row.closest('[inert]')) return row.querySelector<HTMLElement>('button:not(:disabled)')
    return rows?.querySelector<HTMLElement>('button[aria-expanded]') ?? null
  }
  const cancel = useRef(() => {})
  useEffect(() => () => cancel.current(), [])
  useEffect(() => {
    if (!landing || pending.includes(landing.from)) return
    setLanding(null)
    cancel.current()
    let frame = 0
    let frames = 0
    const attempt = () => {
      // A window over the panel holds the focus until it is gone.
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) {
        if (++frames < LANDING_FRAMES) frame = requestAnimationFrame(attempt)
        return
      }
      // On a control of the card on its way out it is as good as nowhere.
      const now = document.activeElement
      if (now && now !== document.body && !now.closest('[inert]')) return
      const to = target.current(landing.to)
      // Focus put there does not show the tooltip of a row's button.
      if (to) returnFocus(to)
    }
    attempt()
    cancel.current = () => cancelAnimationFrame(frame)
  }, [landing, pending])
  return (from: string, to: string) => setLanding({ from, to })
}

// How many rows the room under talk time holds. The box takes the room whatever is
// in it, so what shows does not change what is measured. Measured before the first
// paint (undefined until then); with no height (not laid out, or hidden) it is not known.
function useRowSlots(box: HTMLElement | null) {
  const [slots, setSlots] = useState<number | null | undefined>(undefined)
  useLayoutEffect(() => {
    if (!box) return
    const measure = () => setSlots(box.clientHeight > 0 ? rowSlots(box.clientHeight) : null)
    measure()
    const resized = new ResizeObserver(measure)
    resized.observe(box)
    return () => resized.disconnect()
  }, [box])
  return slots
}

// A row that goes away under the pointer reports no leaving: so the highlight goes
// with the speaker, with a change of what shows, and with the panel itself.
function useClearedHighlight(highlight: KeyStore<string | null>, intent: HoverIntent, rows: readonly SpeakerRowData[], shown: readonly unknown[]) {
  const last = useRef(shown)
  useEffect(() => {
    const id = highlight.get()
    const changed = shown.some((value, i) => value !== last.current[i])
    last.current = shown
    if (changed) intent.cancel()
    if (id !== null && (changed || !rows.some(row => row.id === id))) highlight.set(null)
  })
  useEffect(() => () => highlight.set(null), [highlight])
}

// The highlight changes as the pointer moves: only what it concerns renders, not the
// panel with its review card.
type Highlighting = { highlight: KeyStore<string | null> }

function HighlightedTalkTime({ highlight, intent, ...props }: Highlighting & { intent: HoverIntent } & Omit<ComponentProps<typeof TalkTime>, 'highlightedId' | 'onHighlight'>) {
  return (
    <TalkTime
      {...props}
      highlightedId={useKey(highlight)}
      onHighlight={id => id === null ? intent.leave() : intent.enter(id)}
    />
  )
}

function HighlightedRow({ highlight, ...props }: Highlighting & Extract<SpeakerRowProps, { time: string }> & { speaker: SpeakerRowData }) {
  return <SpeakerRow {...props} highlighted={useIsKey(highlight, props.speaker.id)} />
}

function ShowMoreRow({ highlight, hiddenIds, ...props }: Highlighting & { hiddenIds: readonly string[]; count: number; expanded: boolean; onToggle: () => void; stack: ReactNode }) {
  const highlighted = useSyncExternalStore(highlight.subscribe, () => hiddenIds.includes(highlight.get() ?? ''))
  return <SpeakerRow kind="show-more" {...props} highlighted={highlighted} />
}
