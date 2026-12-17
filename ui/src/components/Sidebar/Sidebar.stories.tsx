import type { Meta, StoryObj } from '@storybook/react-vite'
import { useState } from 'react'
import { IconButton } from '../IconButton/IconButton'
import { MenuAction, MenuDivider } from '../Menu/Menu'
import { QueueRow } from '../QueueRow/QueueRow'
import { Sidebar, type SidebarRecording, type SidebarSection, type SidebarSlot } from './Sidebar'
import styles from './Sidebar.stories.module.css'

const meta: Meta<typeof Sidebar> = {
  component: Sidebar,
  decorators: [Story => <div className={styles.frame}><Story /></div>],
}
export default meta

type Story = StoryObj<typeof Sidebar>

const recording = (id: number, title: string, isNew = false, unknown = false): SidebarRecording => ({
  id,
  title,
  isNew,
  speakers: [
    { id: 'anna', name: 'Anna Petrova', color: 5 },
    unknown ? { id: 'unknown', kind: 'unknown' } : { id: 'mark', name: 'Mark Ellis', color: 1 },
  ],
})

const WEEK: SidebarSection = {
  title: 'This week',
  rows: [recording(3, 'Interview: onboarding feedback', true, true), recording(4, 'Call with Mark'), recording(5, 'Customer call, Acme')],
}
const PINNED: SidebarSection = {
  title: 'Pinned',
  rows: [recording(1, 'Weekly product sync', false, true), recording(2, 'Design review', true, true)],
}
const earlier = (count: number): SidebarSection => ({
  title: 'Earlier',
  rows: Array.from({ length: count }, (_, i) => recording(10 + i, `Recording ${i + 1}`)),
})

export const Default: Story = { args: { sections: [WEEK, earlier(4)] } }
export const WithPinned: Story = { args: { sections: [PINNED, WEEK, earlier(4)], currentId: 1 } }
export const Scrolled: Story = { args: { sections: [PINNED, WEEK, earlier(30)], currentId: 1 } }
export const LongTitles: Story = {
  args: { sections: [{ title: 'This week', rows: [recording(1, 'A title long enough that it has to be cut at the end of the row', true)] }] },
}
// In sections that fold, as in the app: the titles are cut and the speakers stay in the panel.
export const LongTitlesFolding: Story = {
  args: {
    sections: [
      { title: 'Pinned', rows: [recording(1, '03 Final Meeting White Voices of the quarterly planning', false, true)] },
      { title: 'This week', rows: [recording(2, 'A title long enough that it has to be cut at the end of the row', true), recording(3, 'Call with Mark')] },
    ],
    currentId: 1,
    collapsed: [],
    onCollapsedChange: () => {},
  },
}
export const Loading: Story = { args: { state: 'loading' } }
export const Empty: Story = { args: { sections: [] } }
export const Failed: Story = { args: { state: 'error' } }

export const Selecting: Story = {
  render: () => {
    const [currentId, setCurrentId] = useState<number | null>(null)
    return <Sidebar sections={[PINNED, WEEK]} currentId={currentId} onOpen={setCurrentId} />
  },
}

// Several rows selected across sections; the open recording is one of them.
export const SeveralSelected: Story = { args: { sections: [PINNED, WEEK, earlier(4)], currentId: 1, selectedIds: [1, 3, 4] } }

// The open recording taken out of the selection with Ctrl or Cmd: a lighter fill.
export const OpenNotSelected: Story = { args: { sections: [PINNED, WEEK, earlier(4)], currentId: 1, selectedIds: [4, 5] } }

// Ctrl or Cmd adds a row, Shift a range, Ctrl/Cmd+A all of them, Shift with an arrow
// extends from the keyboard; a plain click, a click beside the rows or Escape (in the
// app) clears. The menu of a selected row is for all of them.
export const SelectingSeveral: Story = {
  render: () => {
    const [currentId, setCurrentId] = useState<number | null>(1)
    const [selectedIds, setSelectedIds] = useState<number[] | null>(null)
    return (
      <Sidebar
        sections={[PINNED, WEEK, earlier(4)]}
        currentId={currentId}
        onOpen={setCurrentId}
        selectedIds={selectedIds ?? undefined}
        onSelectionChange={setSelectedIds}
        rowMenu={rowMenu}
      />
    )
  },
}

// Jobs of the queue as the app places them: new files at the top of This week, a job
// over a finished recording in the recording's place.
const job = (key: string, title: string, status: 'waiting' | 'running' | 'failed', extra: { paused?: string; meta?: string } = {}): SidebarSlot => ({
  kind: 'slot',
  key,
  selectable: true,
  row: ({ selected }) => <QueueRow title={title} status={status} selected={selected} {...extra} actions={<IconButton variant="ghost" size="xs" icon="more" label="More" />} />,
})
const withJobs = (paused?: string): SidebarSection[] => [
  { title: 'Pinned', rows: [PINNED.rows[0], job('again', 'Design review', 'waiting')] },
  { title: 'This week', rows: [job('a', 'Team call', paused ? 'waiting' : 'running', paused ? { paused } : { meta: '5 min' }), job('b', 'Interview with Lena', 'waiting'), job('c', 'Broken file', 'failed'), ...WEEK.rows] },
  earlier(4),
]

// Running, waiting and failed jobs among the recordings.
export const WithJobs: Story = { args: { sections: withJobs(), currentId: 1 } }

// The queue paused: a grey dot on the job whose turn it is.
export const WithJobsPaused: Story = { args: { sections: withJobs('Paused while recording'), currentId: 1 } }

// Jobs selected among themselves, never with recordings: the open recording keeps a lighter fill.
export const WithJobsSelected: Story = {
  args: { sections: withJobs(), currentId: 1, selectedSlotKeys: ['a', 'c', 'again'], onSlotSelectionChange: () => {} },
}

// Ctrl or Cmd, Shift and Ctrl/Cmd+A on a job select jobs; on a recording, recordings.
export const SelectingJobs: Story = {
  render: () => {
    const [selectedIds, setSelectedIds] = useState<number[] | null>(null)
    const [selectedSlotKeys, setSelectedSlotKeys] = useState<string[] | null>(null)
    return (
      <Sidebar
        sections={withJobs()}
        currentId={1}
        selectedIds={selectedIds ?? undefined}
        onSelectionChange={setSelectedIds}
        selectedSlotKeys={selectedSlotKeys ?? undefined}
        onSlotSelectionChange={setSelectedSlotKeys}
      />
    )
  },
}

function rowMenu(recordings: SidebarRecording[]) {
  const several = recordings.length > 1
  return (
    <>
      <MenuAction icon="edit" disabled={several}>Rename</MenuAction>
      <MenuAction icon="eye">{recordings.some(recording => recording.isNew) ? 'Mark as read' : 'Mark as unread'}</MenuAction>
      <MenuAction icon="pin">Pin</MenuAction>
      <MenuDivider />
      <MenuAction icon="retry">Transcribe again</MenuAction>
      <MenuDivider />
      <MenuAction icon="delete">{several ? `Delete ${recordings.length} recordings` : 'Delete recording'}</MenuAction>
    </>
  )
}

// Right click a row, or focus it and press the Menu key or Shift+F10.
export const WithRowMenu: Story = { args: { sections: [PINNED, WEEK, earlier(4)], currentId: 1, rowMenu } }

export const Renaming: Story = { args: { sections: [PINNED, WEEK, earlier(4)], currentId: 1, renamingId: 4 } }

// Headers that fold their sections: Earlier folded, with its count; a click folds or unfolds.
export const Folding: Story = {
  render: () => {
    const [collapsed, setCollapsed] = useState<string[]>(['Earlier'])
    return (
      <Sidebar
        sections={withJobs()}
        currentId={1}
        collapsed={collapsed}
        onCollapsedChange={(title, fold) => setCollapsed(current => (fold ? [...current, title] : current.filter(other => other !== title)))}
      />
    )
  },
}

// Pinned in another order: drag a pinned row onto another, or focus it and press Alt
// with Up or Down. A line shows where it lands; the other sections do not move.
export const ReorderingPinned: Story = {
  render: () => {
    const [pinned, setPinned] = useState<SidebarRecording[]>([
      recording(1, 'Weekly product sync', false, true), recording(2, 'Design review', true, true), recording(6, 'Roadmap planning, Q4'),
    ])
    return (
      <Sidebar
        sections={[{ title: 'Pinned', reorderable: true, rows: pinned }, WEEK, earlier(4)]}
        currentId={1}
        onMove={(id, targetId, place) => setPinned(current => {
          const moving = current.find(row => row.id === id)!
          const rest = current.filter(row => row.id !== id)
          const at = rest.findIndex(row => row.id === targetId) + (place === 'after' ? 1 : 0)
          return [...rest.slice(0, at), moving, ...rest.slice(at)]
        })}
      />
    )
  },
}

// Pin and Unpin from a row's menu: the row flies to Pinned or back to its place by date,
// and the rows between make room. Moves within Pinned fly too.
export const PinningFlight: Story = {
  render: () => {
    const all = [...WEEK.rows, ...earlier(4).rows] as SidebarRecording[]
    const [pinned, setPinned] = useState<number[]>([2])
    const unpinned = (section: SidebarSection): SidebarSection => ({ ...section, rows: section.rows.filter(row => !('id' in row && pinned.includes(row.id))) })
    const byId = new Map([...all, recording(2, 'Design review', true, true)].map(row => [row.id, row]))
    const sections = [
      ...(pinned.length > 0 ? [{ title: 'Pinned', reorderable: true, rows: pinned.map(id => byId.get(id)!) }] : []),
      unpinned({ ...WEEK, rows: [byId.get(2)!, ...WEEK.rows] }),
      unpinned(earlier(4)),
    ].filter(section => section.rows.length > 0)
    return (
      <Sidebar
        sections={sections}
        currentId={1}
        rowMenu={targets => {
          const ids = targets.map(target => target.id)
          const pin = ids.some(id => !pinned.includes(id))
          return (
            <MenuAction icon="pin" onSelect={() => setPinned(current => (pin ? [...ids.filter(id => !current.includes(id)), ...current] : current.filter(id => !ids.includes(id))))}>
              {pin ? 'Pin' : 'Unpin'}
            </MenuAction>
          )
        }}
        onMove={(id, targetId, place) => setPinned(current => {
          const rest = current.filter(other => other !== id)
          const at = rest.indexOf(targetId) + (place === 'after' ? 1 : 0)
          return [...rest.slice(0, at), id, ...rest.slice(at)]
        })}
      />
    )
  },
}
