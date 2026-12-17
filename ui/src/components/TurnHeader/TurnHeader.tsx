import type { ComponentPropsWithRef } from 'react'
import { cx } from '../../styles/cx'
import type { SpeakerColor } from '../../styles/speaker-colors'
import { Avatar } from '../Avatar/Avatar'
import { Tooltip } from '../Tooltip/Tooltip'
import styles from './TurnHeader.module.css'

export interface TurnHeaderSpeaker {
  // pending: not worked out yet, as while a job runs; the avatar and the name are
  // skeletons where the speaker will be.
  kind: 'named' | 'unknown' | 'unassigned' | 'pending'
  name: string
  color: SpeakerColor
  // A named speaker's photo.
  photo?: string | null
}

type TurnHeaderProps = Omit<ComponentPropsWithRef<'div'>, 'children'> & {
  speaker: TurnHeaderSpeaker
  time: string
  // Its speaker menu is open: the name looks pressed.
  open?: boolean
  // Gets the button of the avatar and name, for the menu to open under it. Without it
  // the speaker cannot be changed, as while the recording is in the queue.
  onOpenMenu?: (name: HTMLElement) => void
  onSeek?: () => void
}

// The line above the paragraphs of a turn. Its buttons take no stop of Tab: a long
// recording has thousands, so the list moves over them with the arrow keys.
export function TurnHeader({ speaker, time, open, onOpenMenu, onSeek, className, ...props }: TurnHeaderProps) {
  return (
    <div className={cx(styles.turnHeader, className)} {...props}>
      {/* A long name ends in an ellipsis before the time and shows whole in a tooltip. */}
      <Tooltip text={speaker.kind === 'pending' ? '' : speaker.name} whenCut>
        <button
          type="button"
          tabIndex={-1}
          data-nav=""
          className={cx(styles.name, open && styles.open)}
          aria-haspopup={onOpenMenu ? 'dialog' : undefined}
          aria-expanded={onOpenMenu ? (open ?? false) : undefined}
          aria-disabled={onOpenMenu ? undefined : true}
          aria-label={speaker.kind === 'pending' ? 'Speaker not known yet' : undefined}
          onClick={event => onOpenMenu?.(event.currentTarget)}
        >
          {speaker.kind === 'pending' ? (
            <>
              <span className={styles.avatarSkeleton} />
              <span className={styles.nameSkeleton} />
            </>
          ) : (
            <>
              {speaker.kind === 'named'
                ? <Avatar size="small" name={speaker.name} color={speaker.color} photo={speaker.photo} aria-hidden />
                : <Avatar size="small" kind={speaker.kind} aria-hidden />}
              <span className={styles.label}>{speaker.name}</span>
            </>
          )}
        </button>
      </Tooltip>
      <button type="button" tabIndex={-1} data-nav="" className={styles.time} aria-label={`Go to ${time}`} onClick={onSeek}><span className={styles.timeText}>{time}</span></button>
    </div>
  )
}
