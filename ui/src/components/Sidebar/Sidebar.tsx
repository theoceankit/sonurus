import { useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { isTextField } from '../../keys'
import { currentOs } from '../../platform/os'
import { cx } from '../../styles/cx'
import type { StackSpeaker } from '../AvatarStack/AvatarStack'
import { Button } from '../Button/Button'
import { ContextMenu } from '../Menu/Menu'
import { RecordingRow } from '../RecordingRow/RecordingRow'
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
  // The title of the calendar event the recording is linked to.
  event?: string | null
}

export interface SidebarSection {
  title: string
  recordings: SidebarRecording[]
}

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
  className?: string
}

// The list of recordings. A section with nothing in it is not passed at all.
export function Sidebar({ state = 'ready', sections = [], currentId = null, onOpen, selectedIds, onSelectionChange, onRetry, top, rowMenu, renamingId = null, onRenameDone, className }: SidebarProps) {
  const { area, scrollRef, bottom } = useScrollEdges()
  const [menuOf, setMenuOf] = useState<number | null>(null)
  const rows = useRef(new Map<number, HTMLButtonElement>())
  // Where a range with Shift starts: the row last clicked or moved to without Shift.
  // With only the open recording selected, an anchor left from before counts no more:
  // a click starts from the open row and a key from the row in focus.
  const anchor = useRef<number | null>(null)
  const anchorFor = (fallback: number | null) => (selectedIds === undefined ? fallback : anchor.current ?? fallback)
  const recordings = sections.flatMap(section => section.recordings)
  const order = recordings.map(recording => recording.id)
  const selected = selectedIds ?? (currentId === null ? [] : [currentId])
  const select = onSelectionChange
  const withToggleKey = (event: { ctrlKey: boolean; metaKey: boolean }) => (currentOs() === 'mac' ? event.metaKey : event.ctrlKey)

  const click = (event: MouseEvent, id: number) => {
    const from = anchorFor(currentId)
    const next = select ? clickSelection(order, selected, from, id, { toggle: withToggleKey(event), range: event.shiftKey }) : null
    anchor.current = event.shiftKey && next !== null ? from : id
    if (next !== null) return select!(next)
    select?.(null)
    onOpen?.(id)
  }

  const rowOf = (element: EventTarget) => {
    const button = element instanceof Element ? element.closest('button') : null
    for (const [id, row] of rows.current) if (row === button) return id
    return null
  }

  // Up and Down, Home and End move between the rows, with Shift selecting on the way;
  // Ctrl or Cmd with A selects them all.
  const keyDown = (event: KeyboardEvent) => {
    const id = rowOf(event.target)
    if (id === null || event.altKey || (event.target instanceof Element && isTextField(event.target))) return
    if (select && withToggleKey(event) && !event.shiftKey && event.key.toLowerCase() === 'a') {
      event.preventDefault()
      select(order)
      return
    }
    if (event.ctrlKey || event.metaKey) return
    const next = stepFrom(order, id, event.key)
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    if (next === null) return
    rows.current.get(next)?.focus()
    if (event.shiftKey && select) {
      anchor.current = anchorFor(id)
      select(rangeOf(order, anchor.current!, next))
    } else anchor.current = next
  }

  // A click where there is no row clears the selection; one in a row's menu, which
  // React passes up from its portal, is not in the list.
  const clickAround = (event: MouseEvent) => {
    const target = event.target
    if (target instanceof Element && event.currentTarget.contains(target) && !target.closest('button, input')) select?.(null)
  }

  // The menu of a row outside the selection is for that row alone, and the selection goes.
  const menuOpenChange = (id: number, open: boolean) => {
    if (open && !selected.includes(id)) select?.(null)
    setMenuOf(current => (open ? id : current === id ? null : current))
  }

  // The focus goes back to the row unless it already went somewhere else.
  const renameDone = (id: number, next: string | null) => {
    onRenameDone?.(id, next)
    requestAnimationFrame(() => { if (document.activeElement === document.body) rows.current.get(id)?.focus() })
  }

  const recordingRow = (recording: SidebarRecording) => {
    const { id, title, speakers, isNew, event } = recording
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
        event={event}
        current={id === currentId}
        selected={selected.includes(id)}
        menuOpen={menuOf === id}
        renaming={id === renamingId}
        onRenameDone={next => renameDone(id, next)}
        onClick={event => click(event, id)}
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
        <div ref={scrollRef} className={styles.scroll} onKeyDown={keyDown} onClick={clickAround}>
          {state === 'error' && (
            <Stack gap={2} align="start" paddingX={2}>
              <span className={styles.message}>Could not load recordings</span>
              <Button variant="secondary" size="small" onClick={onRetry}>Retry</Button>
            </Stack>
          )}
          {state === 'ready' && sections.length === 0 && (
            <Stack paddingX={2}><span className={styles.message}>No recordings yet</span></Stack>
          )}
          {state === 'ready' && sections.map(section => (
            <section key={section.title} aria-label={section.title} className={styles.section}>
              <SectionHeader title={section.title} />
              <Stack as="ul" gap="half" align="stretch" className={styles.list}>
                {section.recordings.map(recording => <li key={recording.id}>{recordingRow(recording)}</li>)}
              </Stack>
            </section>
          ))}
        </div>
        <ScrollBar area={area} />
        {bottom && <ScrollFade edge="bottom" surface="sunken" size="lg" />}
      </div>
    </div>
  )
}
