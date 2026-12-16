import * as Popover from '@radix-ui/react-popover'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { useId, useState, type ComponentProps } from 'react'
import type { DateFilter } from '../DateFilterMenu/DateFilterMenu'
import { SearchField } from '../SearchField/SearchField'
import type { FilterSpeaker } from '../SpeakerFilterMenu/SpeakerFilterMenu'
import { SpeakerMentionList } from '../SpeakerMentionList/SpeakerMentionList'
import { Titlebar } from '../Titlebar/Titlebar'
import { scaleValue } from '../../styles/scale'
import { SearchPanel, type SearchPanelState, type SearchSort } from './SearchPanel'
import { BARE_RECORDINGS, MANY_RECORDINGS, RECORDINGS, SPEAKERS, SUGGESTIONS } from './search-stories-data'
import styles from './SearchPanel.stories.module.css'

type PanelArgs = Partial<ComponentProps<typeof SearchPanel>>

// The panel with its filters working; the rest is what the story gives.
function Panel({ state, speakerFilter: initialSpeaker = null, dateFilter: initialDate = null, sort: initialSort = 'relevance', ...props }: PanelArgs & { state: SearchPanelState }) {
  const listId = useId()
  const [sort, setSort] = useState<SearchSort>(initialSort)
  const [speakerFilter, setSpeakerFilter] = useState<FilterSpeaker | null>(initialSpeaker)
  const [dateFilter, setDateFilter] = useState<DateFilter | null>(initialDate)
  const first = state.status === 'results' ? state.recordings[0] : undefined
  const [active, setActive] = useState<string | null>(first ? first.hits[0]?.key ?? first.key : null)
  return (
    <SearchPanel
      query="launch"
      speakers={SPEAKERS}
      listId={listId}
      activeHit={active}
      onActiveHit={setActive}
      speakerFilter={speakerFilter}
      dateFilter={dateFilter}
      firstDay={1}
      onSpeakerFilter={setSpeakerFilter}
      onDateFilter={setDateFilter}
      sort={sort}
      onSort={setSort}
      state={state}
      {...props}
    />
  )
}

const meta: Meta<typeof Panel> = {
  component: Panel,
  decorators: [Story => <div className={styles.stand}><Story /></div>],
}
export default meta

type Story = StoryObj<typeof Panel>

const results = (more: 'none' | 'idle' | 'loading' | 'failed' = 'none'): SearchPanelState => ({
  status: 'results', recordings: RECORDINGS, more,
})

export const Results: Story = { args: { state: results(), suggestions: SUGGESTIONS } }
export const NewestFirst: Story = { args: { state: results(), sort: 'newest' } }
export const WithFilters: Story = { args: { state: results(), speakerFilter: SPEAKERS[0], dateFilter: { preset: 'month' } } }
export const CustomRangeFilter: Story = { args: { state: results(), dateFilter: { preset: 'custom', from: '2026-09-01', to: '2026-09-30' } } }
export const SpeakerMenuOpen: Story = { args: { state: results(), initialMenu: 'speaker' } }
export const DateMenuOpen: Story = { args: { state: results(), dateFilter: { preset: 'week' }, initialMenu: 'date' } }
// Less than two characters: what the query language can do, and no search yet.
export const ShortQuery: Story = { args: { state: { status: 'hint' }, query: 'l' } }
export const Loading: Story = { args: { state: { status: 'loading' } } }
export const NoMatches: Story = { args: { state: { status: 'empty' }, query: 'zeppelin' } }
export const NoMatchesWithFilters: Story = { args: { state: { status: 'empty' }, query: 'zeppelin', speakerFilter: SPEAKERS[0], dateFilter: { preset: 'today' } } }
// No words, a speaker chosen: the recordings they speak in, newest first, no order to pick.
export const ByFiltersAlone: Story = { args: { state: { status: 'results', recordings: BARE_RECORDINGS, more: 'none' }, query: '', byFilters: true, speakerFilter: SPEAKERS[0] } }
export const ByFiltersAloneNothing: Story = { args: { state: { status: 'empty' }, query: '', byFilters: true, speakerFilter: SPEAKERS[0], dateFilter: { preset: 'today' } } }
// @an typed: the speakers it fits stand in place of the results.
export const MentionOffered: Story = {
  args: {
    state: results(), query: 'launch @an',
    mentions: <SpeakerMentionList id="mentions" speakers={SPEAKERS.slice(0, 2)} activeId="anna" onSelect={() => {}} />,
  },
}
// The backend's own words for a query it cannot run.
export const QueryRefused: Story = { args: { state: { status: 'refused', message: 'Unclosed quote: close it with " or remove it' }, query: '"launch plan' } }
export const BackendDown: Story = { args: { state: { status: 'failed' } } }
// A long list: more recordings come as it scrolls to the end.
export const LoadingMore: Story = { args: { state: { status: 'results', recordings: MANY_RECORDINGS, more: 'loading' } } }
export const LoadMoreFailed: Story = { args: { state: { status: 'results', recordings: MANY_RECORDINGS, more: 'failed' } } }

// The panel opens over the field of the title bar and grows out of it, as in Slack:
// its own field, at its top, stands where that one was.
const OVER_FIELD = -(scaleValue('--size-control-md') + scaleValue('--space-1'))

function InTitlebar({ state, query: initialQuery = 'launch', startOpen = true, ...props }: PanelArgs & { state: SearchPanelState; startOpen?: boolean }) {
  const [query, setQuery] = useState(initialQuery)
  const [open, setOpen] = useState(startOpen)
  const listId = useId()
  return (
    <Titlebar
      search={(
        <Popover.Root open={open} onOpenChange={setOpen}>
          <Popover.Anchor asChild>
            <div>
              <SearchField
                value={query}
                onValueChange={setQuery}
                placeholder="Search transcripts"
                aria-label="Search transcripts"
                shortcut={['mod', 'K']}
                onFocus={() => setOpen(true)}
              />
            </div>
          </Popover.Anchor>
          <Popover.Portal>
            <Popover.Content asChild align="center" sideOffset={OVER_FIELD} collisionPadding={8} onCloseAutoFocus={event => event.preventDefault()}>
              <Panel
                state={state}
                query={query}
                field={(
                  <SearchField
                    bare
                    autoFocus
                    value={query}
                    onValueChange={setQuery}
                    placeholder="Search transcripts"
                    aria-label="Search transcripts"
                    role="combobox"
                    aria-expanded
                    aria-controls={listId}
                  />
                )}
                {...props}
              />
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      )}
    />
  )
}

export const UnderTheTitlebar: Story = {
  decorators: [Story => <div className={styles.window}><Story /></div>],
  render: args => <InTitlebar {...args} />,
  args: { state: results(), suggestions: SUGGESTIONS },
}

export const UnderTheTitlebarNarrow: Story = {
  decorators: [Story => <div className={`${styles.window} ${styles.narrow}`}><Story /></div>],
  render: args => <InTitlebar {...args} />,
  args: { state: results(), speakerFilter: SPEAKERS[0] },
}

// Closed: a click in the field of the title bar opens the panel over it; Escape or a
// click outside closes it.
export const OpenFromTheTitlebar: Story = {
  decorators: [Story => <div className={styles.window}><Story /></div>],
  render: args => <InTitlebar {...args} startOpen={false} />,
  args: { state: results(), suggestions: SUGGESTIONS },
}

// Less than two characters, under the title bar.
export const UnderTheTitlebarShortQuery: Story = {
  decorators: [Story => <div className={styles.window}><Story /></div>],
  render: args => <InTitlebar {...args} />,
  args: { state: { status: 'hint' }, query: '' },
}
