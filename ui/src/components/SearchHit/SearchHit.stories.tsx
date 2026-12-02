import type { Meta, StoryObj } from '@storybook/react-vite'
import { StateMatrix } from '../../foundations/StateMatrix'
import { Stack } from '../Stack/Stack'
import { RECORDINGS, SPEAKERS } from '../SearchPanel/search-stories-data'
import { SearchHit } from './SearchHit'
import styles from './SearchHit.stories.module.css'

const meta: Meta<typeof SearchHit> = {
  component: SearchHit,
  decorators: [Story => <div role="listbox" aria-label="Results" className={styles.column}><Story /></div>],
}
export default meta

type Story = StoryObj<typeof SearchHit>

const [weekly, interview] = RECORDINGS
const segment = weekly.hits[2]

export const Segment: Story = { args: { ...segment } }
export const Title: Story = { args: { ...weekly.hits[0] } }
export const Note: Story = { args: { ...interview.hits[1] } }
export const Active: Story = { args: { ...segment, active: true } }

// The speakers a segment can have, as the transcript shows them.
export const Speakers: Story = {
  render: () => (
    <Stack gap="half" align="stretch">
      <SearchHit kind="segment" snippet="A named speaker, with the start of the segment." highlights={[[2, 7]]} speaker={SPEAKERS[0]} time="03:12" />
      <SearchHit kind="segment" snippet="A speaker with no name yet." highlights={[[2, 9]]} speaker={{ kind: 'unknown', name: 'Unknown speaker 2' }} time="1:03:12" />
      <SearchHit kind="segment" snippet="A segment of no speaker." highlights={[[2, 9]]} speaker={{ kind: 'unassigned', name: 'Unassigned' }} time="41:05" />
    </Stack>
  ),
}

// Long text is cut at two lines; a long name at the end of its line.
export const Long: Story = {
  render: () => (
    <Stack gap="half" align="stretch">
      <SearchHit
        kind="segment"
        snippet="… and then the launch slipped by a week because the installer for macOS was not signed in time, which nobody noticed until the very last moment before the release went out to everybody …"
        highlights={[[14, 20]]}
        speaker={{ name: 'Maximilian Alexander von Hohenberg-Lichtenstein', color: 3 }}
        time="1:12:48"
      />
      <SearchHit kind="segment" snippet="launch launch launch, every word a match" highlights={[[0, 6], [7, 13], [14, 20]]} speaker={SPEAKERS[3]} time="00:02" />
    </Stack>
  ),
}

// The pointer makes a hit active, as the arrow keys do: there is no hover of its own.
const STATES = ['Default', 'Active'] as const

export const Matrix: Story = {
  decorators: [Story => <Story />],
  render: () => (
    <StateMatrix
      states={STATES}
      wideCells
      rows={(['segment', 'title', 'note'] as const).map(kind => {
        const sample = kind === 'segment' ? segment : kind === 'title' ? weekly.hits[0] : interview.hits[1]
        return {
          label: kind[0].toUpperCase() + kind.slice(1),
          render: state => <div role="listbox" aria-label="Results" className={styles.column}><SearchHit {...sample} active={state === 'Active'} /></div>,
        }
      })}
    />
  ),
}
