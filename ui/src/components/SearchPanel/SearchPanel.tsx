import * as Popover from '@radix-ui/react-popover'
import { useState, type ComponentPropsWithRef, type ReactNode, type UIEvent } from 'react'
import { cx } from '../../styles/cx'
import type { LabelledSpeaker } from '../Avatar/Avatar'
import { Avatar } from '../Avatar/Avatar'
import { Button } from '../Button/Button'
import { dateFilterLabel, DateFilterMenu, type DateFilter } from '../DateFilterMenu/DateFilterMenu'
import { FilterChip } from '../FilterChip/FilterChip'
import { Icon } from '../Icon/Icon'
import { ScrollBar } from '../ScrollBar/ScrollBar'
import { ScrollFade, useScrollEdges } from '../ScrollFade/ScrollFade'
import { SearchHit, type SearchHitKind } from '../SearchHit/SearchHit'
import { SearchResult } from '../SearchResult/SearchResult'
import { SpeakerFilterMenu, type FilterSpeaker } from '../SpeakerFilterMenu/SpeakerFilterMenu'
import shimmer from '../../styles/shimmer.module.css'
import styles from './SearchPanel.module.css'

export interface PanelHit {
  // Unique among all the hits shown: the id of its option.
  key: string
  kind: SearchHitKind
  snippet: string
  highlights: readonly (readonly number[])[]
  speaker?: LabelledSpeaker
  time?: string
}

export interface PanelRecording {
  id: number
  title: string
  date: string
  duration: string
  hitCount: number
  hits: readonly PanelHit[]
}

export type SearchPanelState =
  // Less than two characters typed.
  | { status: 'hint' }
  // The first page is on its way; a new query keeps the last results instead.
  | { status: 'loading' }
  // more: whether more recordings are to come, are on their way or failed to come.
  | { status: 'results'; recordings: readonly PanelRecording[]; more: 'none' | 'idle' | 'loading' | 'failed' }
  | { status: 'empty' }
  // The backend refused the query or a filter, with its reason.
  | { status: 'refused'; message: string }
  // The backend did not answer.
  | { status: 'failed' }

type SearchPanelProps = Omit<ComponentPropsWithRef<'div'>, 'children'> & {
  // The search field, at the top: the panel opens over the field of the title bar
  // and grows out of it, so the field typed in stays where it was.
  field?: ReactNode
  state: SearchPanelState
  query: string
  // The named speakers, for the Speaker filter.
  speakers: readonly FilterSpeaker[]
  // Named speakers whose name or handle starts with a word of the query.
  suggestions?: readonly FilterSpeaker[]
  speakerFilter: FilterSpeaker | null
  dateFilter: DateFilter | null
  onSpeakerFilter: (speaker: FilterSpeaker | null) => void
  onDateFilter: (filter: DateFilter | null) => void
  // The id of the listbox, for the field's aria-controls.
  listId: string
  // The key of the hit under the arrow keys or the pointer.
  activeHit?: string | null
  onActiveHit?: (key: string) => void
  onOpenHit?: (recording: PanelRecording, hit: PanelHit) => void
  onRetry?: () => void
  onLoadMore?: () => void
  // For a story: a filter's menu open.
  initialMenu?: 'speaker' | 'date'
}

// How near the end of the list the next recordings are asked for.
const LOAD_AHEAD = 160

const EXAMPLES: [string, string][] = [
  ['launch', 'Words, found by their beginning'],
  ['"release notes"', 'A phrase, word for word'],
  ['budget OR cost', 'Either of the words'],
  ['launch NOT beta', 'Without a word'],
]

function Message({ children }: { children: ReactNode }) {
  return <div className={styles.message}>{children}</div>
}

// What a search finds, under the field it is typed in: the filters, the speakers the
// query names, then the recordings with their matches.
export function SearchPanel({
  field, state, query, speakers, suggestions = [], speakerFilter, dateFilter, onSpeakerFilter, onDateFilter, listId,
  activeHit, onActiveHit, onOpenHit, onRetry, onLoadMore, initialMenu, className, ...props
}: SearchPanelProps) {
  const [menu, setMenu] = useState<'speaker' | 'date' | null>(initialMenu ?? null)
  const { area, scrollRef, top, bottom } = useScrollEdges()
  const filters = [speakerFilter?.name, dateFilter && dateFilterLabel(dateFilter)].filter(Boolean).join(', ')
  const shownSuggestions = speakerFilter ? [] : suggestions

  const scrolled = (event: UIEvent<HTMLDivElement>) => {
    if (state.status !== 'results' || state.more !== 'idle') return
    const list = event.currentTarget
    if (list.scrollHeight - list.clientHeight - list.scrollTop < LOAD_AHEAD) onLoadMore?.()
  }

  let body: ReactNode
  switch (state.status) {
    case 'hint':
      body = (
        <Message>
          <span className={styles.lead}>Search transcripts, titles and notes</span>
          <dl className={styles.examples}>
            {EXAMPLES.map(([example, meaning]) => (
              <div key={example} className={styles.example}>
                <dt><code className={styles.code}>{example}</code></dt>
                <dd>{meaning}</dd>
              </div>
            ))}
          </dl>
        </Message>
      )
      break
    case 'loading':
      body = <Message><span className={cx(styles.lead, shimmer.shimmer)}>Searching…</span></Message>
      break
    case 'empty':
      body = (
        <Message>
          <span className={styles.lead}>No matches for "{query.trim()}"</span>
          {filters && <span className={styles.detail}>With the filters {filters}</span>}
          {filters && (
            <Button size="small" onClick={() => { onSpeakerFilter(null); onDateFilter(null) }}>Clear filters</Button>
          )}
        </Message>
      )
      break
    case 'refused':
      body = (
        <Message>
          <span className={styles.problem}><Icon name="warning" size={16} className={styles.warning} />{state.message}</span>
        </Message>
      )
      break
    case 'failed':
      body = (
        <Message>
          <span className={styles.lead}>Could not search</span>
          <span className={styles.detail}>The app's backend does not answer.</span>
          <Button size="small" icon="retry" onClick={onRetry}>Retry</Button>
        </Message>
      )
      break
    case 'results':
      body = (
        <>
          {state.recordings.map(recording => (
            <SearchResult
              key={recording.id}
              title={recording.title}
              date={recording.date}
              duration={recording.duration}
              hitCount={recording.hitCount}
            >
              {recording.hits.map(hit => (
                <SearchHit
                  key={hit.key}
                  id={`${listId}-${hit.key}`}
                  kind={hit.kind}
                  snippet={hit.snippet}
                  highlights={hit.highlights}
                  speaker={hit.speaker}
                  time={hit.time}
                  active={hit.key === activeHit}
                  data-active={hit.key === activeHit ? '' : undefined}
                  onPointerMove={() => { if (hit.key !== activeHit) onActiveHit?.(hit.key) }}
                  // The field keeps the focus.
                  onMouseDown={event => event.preventDefault()}
                  onClick={() => onOpenHit?.(recording, hit)}
                />
              ))}
            </SearchResult>
          ))}
          {state.more === 'loading' && <span className={cx(styles.more, shimmer.shimmer)}>Loading more…</span>}
          {state.more === 'failed' && (
            <span className={styles.more}>
              Could not load more
              <Button variant="ghost" size="small" icon="retry" onClick={onRetry}>Retry</Button>
            </span>
          )}
        </>
      )
      break
  }

  return (
    <div className={cx(styles.searchPanel, field !== undefined && styles.withField, className)} {...props}>
      {field !== undefined && (
        <>
          <div className={styles.field}>{field}</div>
          <div className={styles.divider} />
        </>
      )}
      <div className={styles.filters}>
        <Popover.Root open={menu === 'speaker'} onOpenChange={open => setMenu(open ? 'speaker' : null)}>
          <Popover.Trigger asChild>
            <FilterChip
              label="Speaker"
              icon="speakers"
              value={speakerFilter?.name}
              lead={speakerFilter && <Avatar size="xs" name={speakerFilter.name} color={speakerFilter.color} photo={speakerFilter.photo} aria-hidden />}
              open={menu === 'speaker'}
              onClear={() => onSpeakerFilter(null)}
            />
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content asChild align="start" sideOffset={4} collisionPadding={4} aria-label="Filter by speaker">
              <SpeakerFilterMenu
                speakers={speakers}
                selectedId={speakerFilter?.id}
                onSelect={speaker => {
                  onSpeakerFilter(speaker)
                  setMenu(null)
                }}
              />
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
        <Popover.Root open={menu === 'date'} onOpenChange={open => setMenu(open ? 'date' : null)}>
          <Popover.Trigger asChild>
            <FilterChip
              label="Date"
              icon="calendar"
              value={dateFilter ? dateFilterLabel(dateFilter) : undefined}
              open={menu === 'date'}
              onClear={() => onDateFilter(null)}
            />
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content asChild align="start" sideOffset={4} collisionPadding={4} aria-label="Filter by date">
              <DateFilterMenu
                value={dateFilter}
                onChange={filter => {
                  onDateFilter(filter)
                  setMenu(null)
                }}
              />
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      </div>
      {shownSuggestions.length > 0 && (
        <div className={styles.suggestions}>
          <span className={styles.suggestionsLabel}>With</span>
          {shownSuggestions.map(speaker => (
            <button key={speaker.id} type="button" className={styles.suggestion} onClick={() => onSpeakerFilter(speaker)}>
              <Avatar size="xs" name={speaker.name} color={speaker.color} photo={speaker.photo} aria-hidden />
              <span className={styles.suggestionName}>{speaker.name}</span>
            </button>
          ))}
        </div>
      )}
      <div className={styles.divider} />
      <div className={styles.listArea}>
        <div ref={scrollRef} id={listId} role="listbox" aria-label="Search results" className={styles.list} onScroll={scrolled}>
          {body}
        </div>
        {top && <ScrollFade edge="top" surface="raised" />}
        {bottom && <ScrollFade edge="bottom" surface="raised" />}
        <ScrollBar area={area} />
      </div>
    </div>
  )
}
