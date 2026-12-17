import type { ComponentPropsWithRef } from 'react'
import { cx } from '../../styles/cx'
import { speakerColor } from '../../styles/speaker-colors'
import { Avatar, avatarOf, type LabelledSpeaker } from '../Avatar/Avatar'
import { Button } from '../Button/Button'
import { Candidate } from '../Candidate/Candidate'
import { IconButton } from '../IconButton/IconButton'
import { SectionHeader } from '../SectionHeader/SectionHeader'
import { Tooltip } from '../Tooltip/Tooltip'
import { VoiceClip, type VoiceClipProps } from '../VoiceClip/VoiceClip'
import styles from './ReviewCard.module.css'

export interface ReviewCardCandidate {
  id: string
  name: string
  colorIndex: number
  photo?: string | null
  score: number
  suggested: boolean
  // Invited to the meeting: known by the email, or by the name only.
  invited?: 'email' | 'name'
}

export type ReviewCardClip = Omit<VoiceClipProps, 'initialTextExpanded' | 'className'>

type ReviewCardProps = Omit<ComponentPropsWithRef<'section'>, 'children' | 'onSelect'> & {
  speaker: LabelledSpeaker
  // Head = Possible match: a recognized speaker to confirm.
  possibleMatch?: boolean
  // No clip, no player: the audio is gone.
  clip?: ReviewCardClip | null
  candidates: readonly ReviewCardCandidate[]
  selectedId?: string | null
  onSelect?: (id: string) => void
  // The other speakers are in a window of their own.
  onMore?: () => void
  // A new speaker for this voice, without the search first.
  onNewSpeaker?: () => void
  onSkip?: () => void
  onAssign?: () => void
  onClose?: () => void
  // The answer is on its way.
  busy?: boolean
  // For a story.
  initialTextExpanded?: boolean
}

export function ReviewCard({
  speaker, possibleMatch, clip, candidates, selectedId = null, onSelect, onMore, onNewSpeaker, onSkip, onAssign, onClose, busy, initialTextExpanded = false, className, ...props
}: ReviewCardProps) {
  return (
    <section aria-label={`Who is ${speaker.name}?`} className={cx(styles.reviewCard, className)} {...props}>
      <div className={styles.head}>
        <Avatar {...avatarOf(speaker)} size="medium" />
        <div className={styles.who}>
          <Tooltip text={speaker.name} whenCut><span className={styles.name}>{speaker.name}</span></Tooltip>
          {possibleMatch && <span className={styles.caption}>Possible match</span>}
        </div>
      </div>
      <IconButton icon="close" size="small" label="Close review" className={styles.close} onClick={onClose} />
      {clip && <VoiceClip {...clip} initialTextExpanded={initialTextExpanded} className={styles.clip} />}
      <div className={styles.answer}>
        <SectionHeader
          title="Select speaker"
          // Above, it would cover the length and the text of the clip.
          action={<Tooltip text="New speaker" placement="below"><IconButton icon="add" size="small" label="New speaker" onClick={onNewSpeaker} /></Tooltip>}
        />
        {candidates.map(candidate => (
          <Candidate
            key={candidate.id}
            speaker={{ name: candidate.name, color: speakerColor(candidate.colorIndex), photo: candidate.photo }}
            score={candidate.score}
            suggested={candidate.suggested}
            invited={candidate.invited}
            selected={candidate.id === selectedId}
            aria-pressed={candidate.id === selectedId}
            data-review-choice
            onClick={() => onSelect?.(candidate.id)}
          />
        ))}
        <Candidate kind="add" icon="more" data-review-choice onClick={onMore}>More speakers</Candidate>
      </div>
      <div className={styles.actions}>
        <Button variant="secondary" className={styles.action} onClick={onSkip}>Skip</Button>
        <Button variant="primary" className={styles.action} disabled={!selectedId} loading={busy} onClick={onAssign}>Assign</Button>
      </div>
    </section>
  )
}
