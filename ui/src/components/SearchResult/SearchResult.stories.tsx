import type { Meta, StoryObj } from '@storybook/react-vite'
import { RECORDINGS } from '../SearchPanel/search-stories-data'
import { SearchHit } from '../SearchHit/SearchHit'
import { SearchResult } from './SearchResult'
import styles from '../SearchHit/SearchHit.stories.module.css'

const meta: Meta<typeof SearchResult> = {
  component: SearchResult,
  decorators: [Story => <div role="listbox" aria-label="Results" className={styles.column}><Story /></div>],
}
export default meta

type Story = StoryObj<typeof SearchResult>

const [weekly, interview, roadmap] = RECORDINGS

const hits = (recording: typeof weekly) => recording.hits.map(({ key, ...hit }) => <SearchHit key={key} {...hit} />)

// More matches than shown: the count says how many, the line under them how many more.
export const MoreMatches: Story = {
  render: () => <SearchResult title={weekly.title} date={weekly.date} duration={weekly.duration} hitCount={weekly.hitCount}>{hits(weekly)}</SearchResult>,
}

export const AllShown: Story = {
  render: () => <SearchResult title={interview.title} date={interview.date} duration={interview.duration} hitCount={interview.hitCount}>{hits(interview)}</SearchResult>,
}

export const OneMatch: Story = {
  render: () => <SearchResult title={roadmap.title} date={roadmap.date} duration={roadmap.duration} hitCount={1}>{hits(roadmap)}</SearchResult>,
}

export const LongTitle: Story = {
  render: () => (
    <SearchResult title="A title long enough that it has to be cut before the date and the length of the recording" date="12 Dec 2026" duration="2:41:07" hitCount={128}>
      {hits(roadmap)}
    </SearchResult>
  ),
}

// Found by filters alone, without words: the recording is one row to open, no count.
export const ByFiltersAlone: Story = {
  render: () => (
    <>
      {RECORDINGS.map(recording => (
        <SearchResult key={recording.id} title={recording.title} date={recording.date} duration={recording.duration} hitCount={0} />
      ))}
    </>
  ),
}

export const ByFiltersAloneActive: Story = {
  render: () => <SearchResult title={weekly.title} date={weekly.date} duration={weekly.duration} hitCount={0} active />,
}
