import * as Popover from '@radix-ui/react-popover'
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useApi } from '../api/ApiProvider'
import { useSearch, useSpeakers } from '../api/queries'
import type { SearchHit } from '../api/types'
import { localDay } from '../components/Calendar/calendar-days'
import type { DateFilter } from '../components/DateFilterMenu/DateFilterMenu'
import { SearchField } from '../components/SearchField/SearchField'
import { SearchPanel, type PanelHit, type PanelRecording, type SearchSort } from '../components/SearchPanel/SearchPanel'
import type { FilterSpeaker } from '../components/SpeakerFilterMenu/SpeakerFilterMenu'
import { useFirstDayOfWeek } from '../platform/settings'
import { SEARCH_DELAY } from '../styles/motion'
import { scaleValue } from '../styles/scale'
import { dateRange, filterSpeakers, hitKey, MIN_QUERY, moveActive, optionKeys, panelState, recordingKey, suggestionsOf } from './search-state'
import { useSearchShortcut } from './search-keys'

// Where a hit leads: its recording, and in it the segment from its start, the
// block of the note by its place, or nothing more for the title.
export type SearchTarget =
  | { recordingId: number; kind: 'title' }
  | { recordingId: number; kind: 'segment'; start: number }
  | { recordingId: number; kind: 'note'; block: number }

export function searchTarget(recordingId: number, hit: SearchHit): SearchTarget {
  if (hit.kind === 'segment' && hit.start !== null) return { recordingId, kind: 'segment', start: hit.start }
  if (hit.kind === 'note' && hit.block !== null) return { recordingId, kind: 'note', block: hit.block }
  return { recordingId, kind: 'title' }
}

// The panel opens over the field of the title bar and grows out of it, as in Slack:
// its own field, at its top, stands where that one was.
const OVER_FIELD = -(scaleValue('--size-control-md') + scaleValue('--space-1'))
const EDGE = scaleValue('--space-2')

function useDebounced<T>(value: T, delay: number): T {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delay)
    return () => clearTimeout(timer)
  }, [value, delay])
  return settled
}

interface TitlebarSearchProps {
  onOpenHit: (target: SearchTarget) => void
  // For a story: the panel open on a query at the start.
  initialQuery?: string
  initialOpen?: boolean
}

// The search of the title bar: a field there, and over it, while open, the panel with
// its own field, the filters and the results. The query and the filters stay after a
// hit is opened, until they are cleared.
export function TitlebarSearch({ onOpenHit, initialQuery = '', initialOpen = false }: TitlebarSearchProps) {
  const api = useApi()
  const listId = useId()
  const firstDay = useFirstDayOfWeek()
  const [query, setQuery] = useState(initialQuery)
  const [open, setOpen] = useState(initialOpen)
  const [speakerFilter, setSpeakerFilter] = useState<FilterSpeaker | null>(null)
  const [dateFilter, setDateFilter] = useState<DateFilter | null>(null)
  const [sort, setSort] = useState<SearchSort>('relevance')
  const [active, setActive] = useState<string | null>(null)
  const anchor = useRef<HTMLDivElement>(null)
  // Focus given back to the field of the title bar as the panel closes does not open it again.
  const givingBack = useRef(false)
  // A hit was opened: the focus goes to the editor, not back to the field.
  const leftForHit = useRef(false)
  // A press outside closed it: the focus stays where the press put it.
  const leftForPress = useRef(false)

  const settled = useDebounced(query, SEARCH_DELAY)
  const filters = { q: settled, speaker: speakerFilter?.handle, ...dateRange(dateFilter, localDay(api.now())), sort }
  const search = useSearch(filters, open)
  const speakers = useSpeakers().data
  const known = useMemo(() => speakers ?? [], [speakers])
  const filterable = useMemo(() => filterSpeakers(known), [known])
  const pages = search.data?.pages
  // Until the typing rests, what the last query found stays, or the panel waits.
  const typing = settled.trim() !== query.trim()
  const filtered = speakerFilter !== null || dateFilter !== null
  const byFilters = filtered && query.trim().length < MIN_QUERY
  const state = panelState({
    query,
    filtered,
    pages: typing && !pages ? undefined : pages,
    pending: search.isPending || typing,
    error: search.error,
    nextPageError: search.isFetchNextPageError,
    hasNextPage: search.hasNextPage,
    fetchingNextPage: search.isFetchingNextPage,
  }, known)

  // Where each option leads: a hit to its place, a recording shown without hits to itself.
  const hits = useMemo(() => new Map<string, SearchTarget>((pages ?? []).flatMap(page => page.recordings.flatMap(recording => [
    [recordingKey(recording.recording_id), { recordingId: recording.recording_id, kind: 'title' } as const],
    ...recording.hits.map((hit, index) => [hitKey(recording.recording_id, index), searchTarget(recording.recording_id, hit)] as const),
  ]))), [pages])
  const keys = state.status === 'results' ? optionKeys(state.recordings) : []
  const shownActive = active !== null && keys.includes(active) ? active : null

  useSearchShortcut(() => setOpen(true))

  useEffect(() => {
    if (shownActive) document.getElementById(`${listId}-${shownActive}`)?.scrollIntoView({ block: 'nearest' })
  }, [shownActive, listId])

  const openHit = (key: string | null) => {
    const target = key !== null ? hits.get(key) : undefined
    if (!target) return
    leftForHit.current = true
    setOpen(false)
    onOpenHit(target)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      setActive(moveActive(keys, shownActive, event.key === 'ArrowDown' ? 1 : -1))
    } else if (event.key === 'Enter') {
      event.preventDefault()
      openHit(shownActive ?? keys[0] ?? null)
    }
  }

  const openPanel = () => {
    if (givingBack.current) return
    setOpen(true)
  }

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Anchor asChild>
        <div ref={anchor}>
          <SearchField
            value={query}
            onValueChange={value => {
              setQuery(value)
              if (value) setOpen(true)
            }}
            placeholder="Search transcripts"
            aria-label="Search transcripts"
            aria-haspopup="dialog"
            aria-expanded={open}
            shortcut={['mod', 'K']}
            onFocus={openPanel}
            onClick={() => setOpen(true)}
          />
        </div>
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content
          asChild
          align="center"
          sideOffset={OVER_FIELD}
          collisionPadding={EDGE}
          aria-label="Search"
          // The panel's field takes the focus with the caret after the query, once, as
          // the panel opens: a later focus, as from a chip, keeps what is selected.
          onOpenAutoFocus={event => {
            event.preventDefault()
            leftForHit.current = false
            leftForPress.current = false
            const input = (event.currentTarget as HTMLElement).querySelector('input')
            input?.focus()
            input?.setSelectionRange(input.value.length, input.value.length)
          }}
          // The field of the title bar is under the panel: a press there is not outside.
          onInteractOutside={event => {
            if (anchor.current?.contains(event.target as Node)) event.preventDefault()
          }}
          onPointerDownOutside={event => {
            if (!anchor.current?.contains(event.target as Node)) leftForPress.current = true
          }}
          onCloseAutoFocus={event => {
            event.preventDefault()
            if (leftForHit.current || leftForPress.current) return
            givingBack.current = true
            anchor.current?.querySelector('input')?.focus()
            givingBack.current = false
          }}
        >
          <SearchPanel
            field={(
              <SearchField
                bare
                clearOnEscape={false}
                value={query}
                onValueChange={value => {
                  setQuery(value)
                  setActive(null)
                }}
                placeholder="Search transcripts"
                aria-label="Search transcripts"
                role="combobox"
                aria-expanded
                aria-autocomplete="list"
                aria-controls={listId}
                aria-activedescendant={shownActive ? `${listId}-${shownActive}` : undefined}
                onKeyDown={onKeyDown}
              />
            )}
            state={state}
            query={query}
            byFilters={byFilters}
            speakers={filterable}
            suggestions={suggestionsOf(pages?.[0], filterable)}
            speakerFilter={speakerFilter}
            dateFilter={dateFilter}
            firstDay={firstDay}
            onSpeakerFilter={setSpeakerFilter}
            onDateFilter={setDateFilter}
            sort={sort}
            onSort={setSort}
            listId={listId}
            activeHit={shownActive}
            onActiveHit={setActive}
            onOpenHit={(recording: PanelRecording, hit: PanelHit) => { void recording; openHit(hit.key) }}
            onOpenRecording={recording => openHit(recording.key)}
            onRetry={() => {
              if (search.isFetchNextPageError) void search.fetchNextPage()
              else void search.refetch()
            }}
            onLoadMore={() => {
              if (search.hasNextPage && !search.isFetchingNextPage) void search.fetchNextPage()
            }}
          />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
