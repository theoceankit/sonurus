import type { ComponentPropsWithRef } from 'react'
import { cx } from '../../styles/cx'
import { Avatar } from '../Avatar/Avatar'
import type { FilterSpeaker } from '../SpeakerFilterMenu/SpeakerFilterMenu'
import { Tooltip } from '../Tooltip/Tooltip'
import styles from './SpeakerMentionList.module.css'

type SpeakerMentionListProps = Omit<ComponentPropsWithRef<'div'>, 'onSelect'> & {
  // The speakers the @ typed fits, in the order to show them.
  speakers: readonly FilterSpeaker[]
  // The one under the arrow keys or the pointer.
  activeId?: string | null
  onActive?: (speaker: FilterSpeaker) => void
  onSelect: (speaker: FilterSpeaker) => void
}

// The speakers offered for an @ in the search field, in place of the results: the
// focus stays in the field, which moves the highlight with the arrow keys. A row's
// id is the list's id and the speaker's, for the field's aria-activedescendant.
export function SpeakerMentionList({ speakers, activeId, onActive, onSelect, id, className, ...props }: SpeakerMentionListProps) {
  return (
    <div id={id} role="listbox" aria-label="Speakers" className={cx(styles.speakerMentionList, className)} {...props}>
      {speakers.map(speaker => {
        const active = speaker.id === activeId
        return (
          <div
            key={speaker.id}
            id={`${id}-${speaker.id}`}
            role="option"
            aria-selected={active}
            data-active={active ? '' : undefined}
            className={cx(styles.row, active && styles.active)}
            onPointerMove={() => { if (!active) onActive?.(speaker) }}
            // The field keeps the focus.
            onMouseDown={event => event.preventDefault()}
            onClick={() => onSelect(speaker)}
          >
            <Avatar size="small" name={speaker.name} color={speaker.color} photo={speaker.photo} aria-hidden />
            <Tooltip text={speaker.name} whenCut><span className={styles.name}>{speaker.name}</span></Tooltip>
            <Tooltip text={`@${speaker.handle}`} whenCut><span className={styles.handle}>@{speaker.handle}</span></Tooltip>
          </div>
        )
      })}
    </div>
  )
}
