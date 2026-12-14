import { useState } from 'react'
import type { SpeakerTarget } from '../../api/client'
import { useHandleSuggestion, useSpeakerCandidates, useSpeakers, useTranscript } from '../../api/queries'
import { effectiveSpeaker } from '../../api/types'
import { ChooseSpeakerModal } from '../../components/ChooseSpeakerModal/ChooseSpeakerModal'
import { NewSpeakerModal } from '../../components/NewSpeakerModal/NewSpeakerModal'
import { toast } from '../../components/Toast/toast-store'
import { emailToAttach, inviteeRowId, inviteesOf, isInviteeRow, matchInvitees } from './invitees'
import { hasSpeakerNamed, leastUsedColorIndex } from './new-speaker'
import { chooseSpeakerList, preselectedSpeaker } from './speaker-search'
import { handleProblem } from '../Speakers/handles'

// Someone asks who a speaker is: the review, a row of the inspector or a turn.
export interface SpeakerRequest {
  transcriptId: number
  // Whose voice the matches are for.
  speakerId: string
  start: 'choose' | 'new'
  preselected?: string | null
  // A new speaker may come with a photo.
  onAssign: (target: SpeakerTarget & { photo?: Blob }) => Promise<void>
}

interface SpeakerDialogsProps {
  request: SpeakerRequest
  open?: boolean
  onClose: () => void
  onExited?: () => void
}

export function SpeakerDialogs({ request, open = true, onClose, onExited }: SpeakerDialogsProps) {
  const { transcriptId, speakerId, start, preselected = null, onAssign } = request
  const speakers = useSpeakers().data ?? []
  const transcript = useTranscript(transcriptId).data
  const candidates = useSpeakerCandidates(transcriptId).data?.[speakerId]?.candidates ?? []
  // New speaker may be for an invitee with no name: their email goes with the speaker.
  const [view, setView] = useState<{ name: 'choose'; query: string } | { name: 'new'; speakerName: string; email?: string }>(
    start === 'choose' ? { name: 'choose', query: '' } : { name: 'new', speakerName: '' },
  )
  const invitees = matchInvitees(inviteesOf(transcript?.event), speakers)
  const [busy, setBusy] = useState(false)
  // The name as typed in New speaker, for the handle it brings.
  const [typedName, setTypedName] = useState<string | null>(null)
  const newName = typedName ?? (view.name === 'new' ? view.speakerName : '')
  const suggestedHandle = useHandleSuggestion(newName, undefined, view.name === 'new').data
  // One window turning into the other is not a new window.
  const [swapped, setSwapped] = useState(false)

  if (view.name === 'new') {
    return (
      <NewSpeakerModal
        initialName={view.speakerName}
        initialColorIndex={leastUsedColorIndex(speakers)}
        isNameTaken={name => hasSpeakerNamed(speakers, name)}
        suggestedHandle={suggestedHandle}
        onNameChange={setTypedName}
        checkHandle={handle => handleProblem(handle, speakers)}
        onCreate={async (name, colorIndex, handle, photo) => {
          await onAssign({ name, colorIndex, ...(handle ? { handle } : {}), ...(photo ? { photo } : {}), ...(view.email ? { email: view.email } : {}) })
          onClose()
        }}
        onBack={() => {
          if (start === 'new') onClose()
          else {
            setSwapped(true)
            setView({ name: 'choose', query: view.speakerName })
          }
        }}
        onClose={onClose}
        open={open}
        onExited={onExited}
        skipEnter={swapped}
      />
    )
  }

  const recordingSpeakers = transcript?.segments.map(effectiveSpeaker) ?? []
  const assign = async (target: SpeakerTarget) => {
    setBusy(true)
    try {
      await onAssign(target)
      onClose()
    } catch (error) {
      setBusy(false)
      toast({ message: `Failed to assign the speaker: ${(error as Error).message}`, type: 'error' })
    }
  }
  return (
    <ChooseSpeakerModal
      list={(query, category) => ({
        ...chooseSpeakerList({ speakers, candidates, recordingSpeakers, invitees, query, category }),
        ...(category === 'invited' ? { empty: transcript?.event ? 'No one is listed as invited to this event.' : 'Link this recording to an event to see who was invited.' } : {}),
      })}
      initialQuery={view.query}
      initialSelectedId={preselectedSpeaker(preselected, candidates)}
      busy={busy}
      onAssign={id => {
        const invitee = isInviteeRow(id) ? invitees.map(match => match.invitee).find(found => inviteeRowId(found) === id) : undefined
        if (invitee && !invitee.name) {
          // Only an email: the name is for the user to give.
          setSwapped(true)
          setTypedName(null)
          setView({ name: 'new', speakerName: '', email: invitee.email! })
          return
        }
        if (invitee) return void assign({ name: invitee.name!, colorIndex: leastUsedColorIndex(speakers), ...(invitee.email ? { email: invitee.email } : {}) })
        // A speaker known to be invited by the name only takes the invitee's email.
        const email = emailToAttach(invitees, id)
        void assign({ id, ...(email ? { email } : {}) })
      }}
      onNewSpeaker={name => {
        setSwapped(true)
        setTypedName(null)
        setView({ name: 'new', speakerName: name })
      }}
      onClose={onClose}
      open={open}
      onExited={onExited}
      skipEnter={swapped}
    />
  )
}
