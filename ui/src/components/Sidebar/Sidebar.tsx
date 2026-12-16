import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { isTextField } from '../../keys'
import { dropPlace, stepTarget, type DropPlace } from '../../reorder'
import { currentOs } from '../../platform/os'
import { prefersReducedMotion } from '../../presence'
import { cx } from '../../styles/cx'
import { flights, fly, land, movedKeys, placesIn, type Layout, type Place } from './flight'
import type { StackSpeaker } from '../AvatarStack/AvatarStack'
import { Button } from '../Button/Button'
import { ContextMenu } from '../Menu/Menu'
import { RecordingRow } from '../RecordingRow/RecordingRow'
import { Reveal } from '../Reveal/Reveal'
import { ScrollBar } from '../ScrollBar/ScrollBar'
import { ScrollFade, useScrollEdges } from '../ScrollFade/ScrollFade'
import { SectionHeader } from '../SectionHeader/SectionHeader'
import { Stack } from '../Stack/Stack'
import { clickSelection, rangeOf, stepFrom } from './multi-select'
import styles from './Sidebar.module.css'

export interface SidebarRecording {
  id: number
  title: string
  speakers: StackSpeaker[]
  isNew: boolean
}

// What the sidebar tells a selectable row of others: whether it is selected (left out
// while nothing of its kind can be) and the rows its menu is for, by key, in the order
// of the list: those selected when it is one of several, else itself.
export interface SidebarSlotState {
  selected?: boolean
  menuFor: string[]
}

// A row given whole, such as a job of the queue: its own buttons and menu. It stands
// among the recordings and the arrows go through it, but it is never selected with them.
// A selectable one is selected as recordings are, among the rows of its kind alone: a
// selection holds recordings or such rows, never both.
export interface SidebarSlot {
  kind: 'slot'
  key: string
  selectable?: boolean
  row: ReactNode | ((state: SidebarSlotState) => ReactNode)
}

export type SidebarRow = SidebarRecording | SidebarSlot

export interface SidebarSection {
  title: string
  rows: SidebarRow[]
  // Its recordings are put in another order by the user, with onMove: Pinned.
  reorderable?: boolean
}

// What a dragged recording carries. A drag without it, such as files from outside, is
// not a row's: the window's drop zone takes files only.
export const RECORDING_DRAG_TYPE = 'application/x-sonorus-recording'
const carriesRecording = (event: DragEvent) => Array.from(event.dataTransfer.types).includes(RECORDING_DRAG_TYPE)

const isSlot = (row: SidebarRow): row is SidebarSlot => 'kind' in row && row.kind === 'slot'
// Every row has a key of its own for the arrows: a recording by its id, a slot by its key.
const keyOf = (row: SidebarRow) => (isSlot(row) ? `slot:${row.key}` : `rec:${row.id}`)

interface SidebarProps {
  state?: 'loading' | 'error' | 'ready'
  sections?: SidebarSection[]
  // The recording open in the editor, and a plain click that opens one.
  currentId?: number | null
  onOpen?: (id: number) => void
  // The rows selected, in the order of the list; left out, only the open one is. With
  // onSelectionChange, Ctrl or Cmd, Shift, Ctrl/Cmd+A and Shift with an arrow select
  // several; null goes back to only the open one, as a plain click or Escape does.
  selectedIds?: number[]
  onSelectionChange?: (ids: number[] | null) => void
  // The same for the selectable rows of others, by key: the one open, those selected
  // (left out, only the open one is) and a change, null for the open one alone. A
  // selection of one kind is reported with null for the other.
  currentSlotKey?: string | null
  selectedSlotKeys?: string[]
  onSlotSelectionChange?: (keys: string[] | null) => void
  onRetry?: () => void
  // Above the list, such as the recording in progress and the transcription queue.
  // It takes up to 40 % of the height, and what it holds scrolls inside; nothing is
  // reserved for it when it renders nothing. Its sections pad their own sides, so a
  // scroll bar of theirs can stand at the sidebar's edge.
  top?: ReactNode
  // The items of a row's menu, opened by a right click, the Menu key or Shift+F10: for
  // the rows selected when the row is one of them, else for the row alone.
  rowMenu?: (recordings: SidebarRecording[]) => ReactNode
  // The recording whose title is a field, and what was typed in it (null: cancelled).
  renamingId?: number | null
  onRenameDone?: (id: number, next: string | null) => void
  // The sections folded, by title. With onCollapsedChange a click on a header folds
  // its section or unfolds it; the rows of a folded one are out of the arrows' way and
  // of the selection, and folding takes them out of it.
  collapsed?: readonly string[]
  onCollapsedChange?: (title: string, collapsed: boolean) => void
  // A recording of a reorderable section dragged onto another of it, or moved a step
  // past one with Alt+Up and Alt+Down: it goes before or after targetId. Rows of others
  // in the section stay where they are and are passed over. The row keeps the focus
  // once the new order shows.
  onMove?: (id: number, targetId: number, place: DropPlace) => void
  className?: string
}

// The list of recordings, with rows of others among them. A section with nothing in it
// is not passed at all.
export function Sidebar({ state = 'ready', sections = [], currentId = null, onOpen, selectedIds, onSelectionChange, currentSlotKey = null, selectedSlotKeys, onSlotSelectionChange, onRetry, top, rowMenu, renamingId = null, onRenameDone, collapsed = [], onCollapsedChange, onMove, className }: SidebarProps) {
  const { area, scrollRef, bottom } = useScrollEdges()
  const [menuOf, setMenuOf] = useState<number | null>(null)
  const rows = useRef(new Map<number, HTMLButtonElement>())
  // The recording dragged, and the row it would land next to now.
  const [dragged, setDragged] = useState<number | null>(null)
  const [dropAt, setDropAt] = useState<{ id: number; place: DropPlace } | null>(null)
  // A recording moved from the keyboard, and where it was: it gets the focus back once
  // it shows in another place, which moving its row in the page may have taken away.
  const moved = useRef<{ id: number; at: number } | null>(null)
  // The rows of others, by key: the arrows give the focus to their first button.
  const slots = useRef(new Map<string, HTMLLIElement>())
  // Where a range with Shift starts, by row key: the row last clicked or moved to
  // without Shift. With only the open row selected, an anchor left from before counts
  // no more: a click starts from the open row and a key from the row in focus.
  const anchor = useRef<string | null>(null)
  const picked = selectedIds !== undefined || selectedSlotKeys !== undefined
  const anchorOf = (kind: 'rec:' | 'slot:') => (picked && anchor.current?.startsWith(kind) ? anchor.current.slice(kind.length) : null)
  const folds = onCollapsedChange !== undefined
  const isFolded = (title: string) => folds && collapsed.includes(title)
  // The rows to be seen: those of folded sections are neither moved to nor selected.
  const all = sections.flatMap(section => (isFolded(section.title) ? [] : section.rows))
  const recordings = all.filter((row): row is SidebarRecording => !isSlot(row))
  const order = recordings.map(recording => recording.id)
  // The recordings that move in the section a recording is in, in its order; none
  // outside a reorderable one.
  const movable = new Map<number, number[]>()
  if (onMove) {
    for (const section of sections) {
      if (!section.reorderable || isFolded(section.title)) continue
      const ids = section.rows.filter((row): row is SidebarRecording => !isSlot(row)).map(row => row.id)
      for (const id of ids) movable.set(id, ids)
    }
  }
  const movableWith = (id: number): number[] => movable.get(id) ?? []

  // A recording pinned, unpinned or moved in a reorderable section: its row flies to its
  // new place and the others make room (flight.ts). Only such a change is played; a new
  // recording, a job or a section that folds take their places at once. Where the rows
  // are seen is taken as the page still shows the old order, before it changes.
  const layout: Layout = sections.map(section => ({ title: section.title, keys: section.rows.map(keyOf) }))
  const reorderedKey = state === 'ready'
    ? sections.filter(section => section.reorderable).map(section => `${section.title}:${section.rows.filter(row => !isSlot(row)).map(keyOf).join(',')}`).join('|')
    : null
  const shown = useRef<{ key: string; layout: Layout } | null>(null)
  const leaving = useRef<Map<string, Place> | null>(null)
  if (reorderedKey !== null && shown.current && shown.current.key !== reorderedKey && !leaving.current) leaving.current = placesIn(area)
  useLayoutEffect(() => {
    if (leaving.current && area && shown.current) {
      fly(area, flights(leaving.current, placesIn(area), movedKeys(shown.current.layout, layout), prefersReducedMotion()))
    }
    leaving.current = null
    if (reorderedKey !== null) shown.current = { key: reorderedKey, layout }
  })
  const landed = (event: { target: EventTarget }, kind: 'fly' | 'arrive') => {
    const element = event.target as HTMLElement
    if (element.dataset?.flying === kind) land(element)
  }
  useEffect(() => {
    if (!moved.current || order.indexOf(moved.current.id) === moved.current.at) return
    const row = rows.current.get(moved.current.id)
    moved.current = null
    if (row && document.activeElement !== row) row.focus()
  })
  const pickable = (row: SidebarRow): boolean => isSlot(row) && !!row.selectable && onSlotSelectionChange !== undefined
  const slotOrder = all.filter(isSlot).filter(pickable).map(slot => slot.key)
  // Where the arrows go: every row, recordings and others.
  const keys = all.map(keyOf)
  // One selection at a time: of the rows of others while it is given, else of recordings.
  const selected = selectedSlotKeys !== undefined ? [] : selectedIds ?? (currentId === null ? [] : [currentId])
  const selectedSlots = selectedSlotKeys ?? (selectedIds === undefined && currentSlotKey !== null ? [currentSlotKey] : [])
  const select = onSelectionChange
  const withToggleKey = (event: { ctrlKey: boolean; metaKey: boolean }) => (currentOs() === 'mac' ? event.metaKey : event.ctrlKey)
  // A selection of one kind takes the other away.
  const pickRecordings = (ids: number[]) => {
    if (selectedSlotKeys !== undefined) onSlotSelectionChange?.(null)
    select?.(ids)
  }
  const pickSlots = (slotKeys: string[]) => {
    if (selectedIds !== undefined) select?.(null)
    onSlotSelectionChange?.(slotKeys)
  }
  const backToOpen = () => {
    select?.(null)
    onSlotSelectionChange?.(null)
  }

  const click = (event: MouseEvent, id: number) => {
    const at = anchorOf('rec:')
    const from = at === null ? currentId : Number(at)
    const next = select ? clickSelection(order, selected, from, id, { toggle: withToggleKey(event), range: event.shiftKey }) : null
    const start = event.shiftKey && next !== null ? from : id
    anchor.current = start === null ? null : `rec:${start}`
    if (next !== null) return pickRecordings(next)
    backToOpen()
    onOpen?.(id)
  }

  // A click on the main button of a selectable row of others with Ctrl or Cmd, or Shift,
  // changes the selection and goes no further, so the row does not open; a plain one goes
  // on to the row, which opens, and leaves the open row alone selected. Any other click in
  // a row of others is its own: on a button of a selected one, such as its More, the
  // selection stays for its menu.
  const slotClick = (event: MouseEvent<HTMLLIElement>, slot: SidebarSlot) => {
    const main = event.target instanceof Element && event.target.closest('button') === event.currentTarget.querySelector('button')
    if (pickable(slot) && !main && selectedSlots.includes(slot.key)) return
    if (pickable(slot) && main) {
      const from = anchorOf('slot:') ?? currentSlotKey
      const range = event.shiftKey
      const next = clickSelection(slotOrder, selectedSlots, from, slot.key, { toggle: withToggleKey(event), range })
      if (next !== null) {
        event.preventDefault()
        event.stopPropagation()
        anchor.current = `slot:${range && from !== null && slotOrder.includes(from) ? from : slot.key}`
        return pickSlots(next)
      }
      anchor.current = `slot:${slot.key}`
    }
    backToOpen()
  }

  // The row a key was pressed in: a recording's button, or anywhere in a slot.
  const rowOf = (element: EventTarget): string | null => {
    if (!(element instanceof Element)) return null
    const button = element.closest('button')
    for (const [id, row] of rows.current) if (row === button) return `rec:${id}`
    for (const [key, item] of slots.current) if (item.contains(element)) return `slot:${key}`
    return null
  }
  const idOf = (key: string) => (key.startsWith('rec:') ? Number(key.slice(4)) : null)
  const focusRow = (key: string) => {
    const id = idOf(key)
    if (id !== null) rows.current.get(id)?.focus()
    else slots.current.get(key.slice(5))?.querySelector('button')?.focus()
  }

  // The kind of a row for the selection: a recording, a selectable row of others, or neither.
  const kindOf = (key: string) => (key.startsWith('rec:') ? 'rec:' : slotOrder.includes(key.slice(5)) ? 'slot:' : null)

  // Up and Down, Home and End move between the rows, rows of others too, with Shift
  // selecting the rows of the anchor's kind on the way; Ctrl or Cmd with A selects every
  // row of the kind in focus: the selectable rows of others, or else the recordings.
  const keyDown = (event: KeyboardEvent) => {
    const key = rowOf(event.target)
    if (key === null || (event.target instanceof Element && isTextField(event.target))) return
    if (event.altKey) return moveByKey(event, key)
    if (withToggleKey(event) && !event.shiftKey && event.key.toLowerCase() === 'a') {
      if (kindOf(key) === 'slot:') {
        event.preventDefault()
        pickSlots(slotOrder)
      } else if (select) {
        event.preventDefault()
        pickRecordings(order)
      }
      return
    }
    if (event.ctrlKey || event.metaKey) return
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const nextKey = stepFrom(keys, key, event.key)
    if (nextKey === null) return
    focusRow(nextKey)
    if (!event.shiftKey) {
      if (kindOf(nextKey) !== null) anchor.current = nextKey
      return
    }
    // Rows of another kind are passed by: the range goes on from the rows of the
    // anchor's kind either side. Without an anchor it starts from the row left.
    const start = (picked && anchor.current !== null && kindOf(anchor.current) !== null ? anchor.current : null)
      ?? (kindOf(key) !== null ? key : kindOf(nextKey) !== null ? nextKey : null)
    if (start === null) return
    const kind = kindOf(start)!
    const end = kindOf(nextKey) === kind ? nextKey : kindOf(key) === kind ? key : null
    if (end === null) return
    anchor.current = start
    if (kind === 'slot:') pickSlots(rangeOf(slotOrder, start.slice(5), end.slice(5)))
    else if (select) pickRecordings(rangeOf(order, Number(start.slice(4)), Number(end.slice(4))))
  }

  // Alt+Up and Alt+Down: a step past the next recording of the section that moves.
  const moveByKey = (event: KeyboardEvent, key: string) => {
    const id = idOf(key)
    if (id === null || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
    const among = movableWith(id)
    if (among.length === 0) return
    event.preventDefault()
    const to = stepTarget(among, id, event.key === 'ArrowUp' ? -1 : 1)
    if (!to) return
    moved.current = { id, at: order.indexOf(id) }
    onMove?.(id, to.target, to.place)
  }

  // A recording of a reorderable section drags onto another of the same section.
  const dragProps = (id: number) => {
    if (movableWith(id).length === 0) return {}
    const takes = (event: DragEvent) => carriesRecording(event) && dragged !== null && movableWith(id).includes(dragged)
    const over = (event: DragEvent<HTMLButtonElement>) => {
      if (!takes(event)) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
      const next = dragged === id ? null : { id, place: dropPlace(event.currentTarget.getBoundingClientRect(), event.clientY) }
      setDropAt(current => (next?.id === current?.id && next?.place === current?.place ? current : next))
    }
    return {
      draggable: true,
      'aria-keyshortcuts': 'Alt+ArrowUp Alt+ArrowDown',
      onDragStart: (event: DragEvent<HTMLButtonElement>) => {
        event.dataTransfer.setData(RECORDING_DRAG_TYPE, String(id))
        event.dataTransfer.effectAllowed = 'move'
        setDragged(id)
      },
      // On entering too: the browser may send no dragover until the pointer moves again.
      onDragEnter: over,
      onDragOver: over,
      onDragLeave: (event: DragEvent<HTMLButtonElement>) => {
        // The next row may have taken the line already: this one takes away only its own.
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropAt(current => (current?.id === id ? null : current))
      },
      onDrop: (event: DragEvent<HTMLButtonElement>) => {
        if (!takes(event)) return
        event.preventDefault()
        const from = Number(event.dataTransfer.getData(RECORDING_DRAG_TYPE))
        setDropAt(null)
        if (from !== id) onMove?.(from, id, dropPlace(event.currentTarget.getBoundingClientRect(), event.clientY))
      },
      onDragEnd: () => {
        setDragged(null)
        setDropAt(null)
      },
    }
  }

  // A click where there is no row clears the selection; one in a row's menu, which
  // React passes up from its portal, is not in the list.
  const clickAround = (event: MouseEvent) => {
    const target = event.target
    if (target instanceof Element && event.currentTarget.contains(target) && !target.closest('button, input')) backToOpen()
  }

  // The menu of a row outside the selection is for that row alone, and the selection goes.
  const menuOpenChange = (id: number, open: boolean) => {
    if (open && !selected.includes(id)) backToOpen()
    setMenuOf(current => (open ? id : current === id ? null : current))
  }

  // What was selected in a section goes as it folds; null when the open one is all that is left.
  const fold = (section: SidebarSection, expanded: boolean) => {
    if (!expanded && selectedIds !== undefined && select) {
      const inside = new Set(section.rows.filter((row): row is SidebarRecording => !isSlot(row)).map(row => row.id))
      const left = selectedIds.filter(id => !inside.has(id))
      if (left.length !== selectedIds.length) select(left.length === 0 ? null : left)
    }
    if (!expanded && selectedSlotKeys !== undefined && onSlotSelectionChange) {
      const inside = new Set(section.rows.filter(isSlot).map(slot => slot.key))
      const left = selectedSlotKeys.filter(key => !inside.has(key))
      if (left.length !== selectedSlotKeys.length) onSlotSelectionChange(left.length === 0 ? null : left)
    }
    onCollapsedChange?.(section.title, !expanded)
  }

  // The focus goes back to the row unless it already went somewhere else.
  const renameDone = (id: number, next: string | null) => {
    onRenameDone?.(id, next)
    requestAnimationFrame(() => { if (document.activeElement === document.body) rows.current.get(id)?.focus() })
  }

  const slotRow = (slot: SidebarSlot) => {
    if (typeof slot.row !== 'function') return slot.row
    if (!pickable(slot)) return slot.row({ menuFor: [slot.key] })
    const among = selectedSlots.includes(slot.key)
    return slot.row({
      selected: among,
      menuFor: among && selectedSlots.length > 1 ? slotOrder.filter(key => selectedSlots.includes(key)) : [slot.key],
    })
  }

  const recordingRow = (recording: SidebarRecording) => {
    const { id, title, speakers, isNew } = recording
    const targets = selected.includes(id) && selected.length > 1
      ? recordings.filter(other => selected.includes(other.id))
      : [recording]
    const row = (
      <RecordingRow
        ref={(element: HTMLButtonElement | null) => {
          if (element) rows.current.set(id, element)
          else rows.current.delete(id)
        }}
        title={title}
        speakers={speakers}
        isNew={isNew}
        current={id === currentId}
        selected={selected.includes(id)}
        menuOpen={menuOf === id}
        renaming={id === renamingId}
        onRenameDone={next => renameDone(id, next)}
        onClick={event => click(event, id)}
        drop={dropAt?.id === id ? dropAt.place : null}
        dragging={dragged === id}
        {...dragProps(id)}
      />
    )
    if (!rowMenu) return row
    return (
      // Kept while the title is a field, so a menu closing as Rename is chosen is not
      // taken away in the middle; the field has the browser's menu for its text.
      <ContextMenu
        disabled={id === renamingId}
        content={rowMenu(targets)}
        onOpenChange={open => menuOpenChange(id, open)}
        // An item that put a field or a dialog in front keeps the focus there.
        onCloseAutoFocus={event => { if (document.activeElement && document.activeElement !== document.body) event.preventDefault() }}
      >
        {row}
      </ContextMenu>
    )
  }

  return (
    <div className={cx(styles.sidebar, className)}>
      {top && <Stack paddingTop={3} className={styles.top}>{top}</Stack>}
      <div className={styles.listArea}>
        <div
          ref={scrollRef}
          className={styles.scroll}
          onKeyDown={keyDown}
          onClick={clickAround}
          onTransitionEnd={event => { if (event.propertyName === 'transform') landed(event, 'fly') }}
          onTransitionCancel={event => { if (event.propertyName === 'transform') landed(event, 'fly') }}
          onAnimationEnd={event => landed(event, 'arrive')}
        >
          {state === 'error' && (
            <Stack gap={2} align="start" paddingX={2}>
              <span className={styles.message}>Could not load recordings</span>
              <Button variant="secondary" size="small" onClick={onRetry}>Retry</Button>
            </Stack>
          )}
          {state === 'ready' && sections.length === 0 && (
            <Stack paddingX={2}><span className={styles.message}>No recordings yet</span></Stack>
          )}
          {state === 'ready' && sections.map(section => {
            const folded = isFolded(section.title)
            const list = (
              <Stack as="ul" gap="half" align="stretch" className={styles.list}>
                {section.rows.map(row => (isSlot(row)
                  ? (
                    // A click or a menu of its own is for it alone: the selection goes, unless
                    // the row is one of the selection.
                    <li
                      key={keyOf(row)}
                      data-flight={keyOf(row)}
                      ref={item => {
                        if (item) slots.current.set(row.key, item)
                        else slots.current.delete(row.key)
                      }}
                      onClickCapture={event => slotClick(event, row)}
                      onContextMenu={() => { if (!(pickable(row) && selectedSlots.includes(row.key))) backToOpen() }}
                    >
                      {slotRow(row)}
                    </li>
                  )
                  : <li key={keyOf(row)} data-flight={keyOf(row)}>{recordingRow(row)}</li>))}
              </Stack>
            )
            return (
              <section key={section.title} aria-label={section.title} className={styles.section}>
                {folds
                  ? <SectionHeader data-flight={`head:${section.title}`} title={section.title} meta={folded ? String(section.rows.length) : undefined} expanded={!folded} onExpandedChange={expanded => fold(section, expanded)} />
                  : <SectionHeader data-flight={`head:${section.title}`} title={section.title} />}
                {/* A row flying to another section is seen past the box it folds in. */}
                {folds ? <Reveal open={!folded} overflowAtRest="visible">{list}</Reveal> : list}
              </section>
            )
          })}
        </div>
        <ScrollBar area={area} />
        {bottom && <ScrollFade edge="bottom" surface="sunken" size="lg" />}
      </div>
    </div>
  )
}
