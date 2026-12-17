import type { ComponentPropsWithRef, ReactNode } from 'react'
import { cx } from '../../styles/cx'
import { Avatar, avatarOf, type LabelledSpeaker } from '../Avatar/Avatar'
import { Badge } from '../Badge/Badge'
import { Icon } from '../Icon/Icon'
import type { IconName } from '../Icon/icon-names'
import { Tooltip } from '../Tooltip/Tooltip'
import styles from './Candidate.module.css'

type Common = Omit<ComponentPropsWithRef<'button'>, 'children'> & {
  // Where the arrow keys have got to, as hover looks.
  active?: boolean
}

export type CandidateProps = Common & (
  // badge tells apart speakers with the same name; handle, under the name, says who
  // exactly; time is how long they talk, after usage. invited: invited to the meeting,
  // known by the email or, a hint only, by the name. email: under the name in place of
  // a handle, for an invitee who is no speaker yet.
  | { kind?: 'speaker'; speaker: LabelledSpeaker; handle?: string | null; email?: string | null; score?: number; suggested?: boolean; usage?: string; time?: string; badge?: string; invited?: 'email' | 'name'; selected?: boolean; children?: never; icon?: never }
  | { kind: 'add'; children: ReactNode; icon?: IconName; speaker?: never; handle?: never; email?: never; score?: never; suggested?: never; usage?: never; time?: never; badge?: never; invited?: never; selected?: never }
)

const percent = (score: number) => `${Math.round(score * 100)}%`

// One answer to who this is: the card lists a few of them, the search all.
export function Candidate({ kind = 'speaker', speaker, handle, email, score, suggested, usage, time, badge, invited, selected, active, icon = 'add', children, type = 'button', className, ...props }: CandidateProps) {
  const classes = cx(styles.candidate, selected && styles.selected, active && styles.active, className)
  if (kind === 'add') {
    return (
      <button type={type} className={classes} {...props}>
        <span className={styles.plus}><Icon name={icon} size={16} /></span>
        <span className={styles.addLabel}>{children}</span>
      </button>
    )
  }
  const below = handle ? `@${handle}` : email
  const badges = (
    <>
      {badge && <Badge className={styles.badge}>{badge}</Badge>}
      {invited && <Badge tone={invited === 'email' ? 'accent' : 'neutral'} className={styles.badge}>{invited === 'email' ? 'Invited' : 'Maybe invited'}</Badge>}
    </>
  )
  // A name or a handle cut to fit shows whole in a tooltip.
  return (
    <Tooltip text={below ? `${speaker!.name} ${below}` : speaker!.name} whenCut>
      <button type={type} className={classes} {...props}>
        <Avatar {...avatarOf(speaker!)} size="small" />
        {below ? (
          <span className={styles.who}>
            <span className={styles.nameLine}>
              <span className={cx(styles.name, selected && styles.strong)}>{speaker!.name}</span>
              {badges}
            </span>
            <span className={styles.handle}>{below}</span>
          </span>
        ) : (
          <>
            <span className={cx(styles.name, selected && styles.strong)}>{speaker!.name}</span>
            {badges}
          </>
        )}
        {suggested && <span role="img" aria-label="Suggested" className={styles.mark}><Icon name="sparkle" size={14} /></span>}
        {score !== undefined && <span className={cx(styles.meta, suggested && styles.mark)}>{percent(score)}</span>}
        {usage && <span className={styles.meta}>{usage}</span>}
        {time && <span className={cx(styles.meta, styles.time)}>{time}</span>}
      </button>
    </Tooltip>
  )
}
