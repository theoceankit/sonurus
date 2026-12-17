import { useEffect, useId, useRef, useState, type ComponentPropsWithRef, type KeyboardEvent } from 'react'
import { cx } from '../../styles/cx'
import type { SpeakerColor } from '../../styles/speaker-colors'
import { Avatar } from '../Avatar/Avatar'
import { Icon } from '../Icon/Icon'
import { MenuSurface } from '../Menu/Menu'
import { ScrollBar } from '../ScrollBar/ScrollBar'
import { SearchField } from '../SearchField/SearchField'
import { Tooltip } from '../Tooltip/Tooltip'
import styles from './SpeakerFilterMenu.module.css'

export interface FilterSpeaker {
  id: string
  name: string
  handle: string
  color: SpeakerColor
  photo?: string | null
}

type SpeakerFilterMenuProps = Omit<ComponentPropsWithRef<'div'>, 'onSelect'> & {
  // The named speakers, in the order to show them.
  speakers: readonly FilterSpeaker[]
  // The one the search is filtered by.
  selectedId?: string | null
  onSelect: (speaker: FilterSpeaker) => void
  // For a story: the search without typing.
  initialQuery?: string
}

// A speaker whose name has a word, or whose handle, starting with the text typed.
export function matchesSpeaker(speaker: FilterSpeaker, query: string): boolean {
  const q = query.trim().toLowerCase().replace(/^@/, '')
  if (!q) return true
  return speaker.handle.toLowerCase().startsWith(q) || speaker.name.toLowerCase().split(/\s+/).some(word => word.startsWith(q))
}

// The panel of the Speaker filter: the focus stays in its search field, and the
// arrow keys move a highlight over the speakers.
export function SpeakerFilterMenu({ speakers, selectedId, onSelect, initialQuery = '', className, onKeyDown, ...props }: SpeakerFilterMenuProps) {
  const [query, setQuery] = useState(initialQuery)
  const [active, setActive] = useState(0)
  const [listArea, setListArea] = useState<HTMLElement | null>(null)
  const list = useRef<HTMLDivElement>(null)
  const listId = useId()
  const rows = speakers.filter(speaker => matchesSpeaker(speaker, query))

  useEffect(() => {
    list.current?.querySelector('[data-active]')?.scrollIntoView({ block: 'nearest' })
  }, [active])

  const keyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(event)
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      setActive(current => Math.max(0, Math.min(rows.length - 1, current + (event.key === 'ArrowDown' ? 1 : -1))))
    } else if (event.key === 'Enter' && rows[active]) {
      event.preventDefault()
      onSelect(rows[active])
    }
  }

  return (
    <MenuSurface className={cx(styles.menu, className)} onKeyDown={keyDown} {...props}>
      <SearchField
        autoFocus
        placeholder="Search speakers"
        aria-label="Search speakers"
        aria-controls={listId}
        aria-activedescendant={rows[active] ? `${listId}-${rows[active].id}` : undefined}
        value={query}
        onValueChange={value => {
          setQuery(value)
          setActive(0)
        }}
      />
      <div ref={node => { list.current = node; setListArea(node) }} id={listId} role="listbox" aria-label="Speakers" className={styles.list}>
        {rows.map((speaker, index) => {
          const selected = speaker.id === selectedId
          return (
            <div
              key={speaker.id}
              id={`${listId}-${speaker.id}`}
              role="option"
              aria-selected={selected}
              data-active={index === active ? '' : undefined}
              className={cx(styles.row, index === active && styles.active)}
              onPointerMove={() => setActive(index)}
              onClick={() => onSelect(speaker)}
            >
              <Avatar size="small" name={speaker.name} color={speaker.color} photo={speaker.photo} aria-hidden />
              <Tooltip text={speaker.name} whenCut><span className={styles.name}>{speaker.name}</span></Tooltip>
              <Tooltip text={`@${speaker.handle}`} whenCut><span className={styles.handle}>@{speaker.handle}</span></Tooltip>
              <span className={styles.check}>{selected && <Icon name="check" size={12} />}</span>
            </div>
          )
        })}
        {rows.length === 0 && (
          <span className={styles.empty}>{query.trim() ? `No speakers match "${query.trim()}"` : 'No speakers with a name yet'}</span>
        )}
      </div>
      <ScrollBar area={listArea} />
    </MenuSurface>
  )
}
