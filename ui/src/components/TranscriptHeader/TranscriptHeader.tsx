import * as Popover from '@radix-ui/react-popover'
import { useRef, useState, type ComponentPropsWithRef, type ReactNode } from 'react'
import type { RecordingEvent } from '../../api/types'
import { markNotImplemented } from '../../not-implemented'
import { cx } from '../../styles/cx'
import { EventPopover } from '../EventPopover/EventPopover'
import { ExportSheet, type ExportSheetProps } from '../ExportSheet/ExportSheet'
import { Icon } from '../Icon/Icon'
import { IconButton, type IconButtonProps } from '../IconButton/IconButton'
import { Menu, MenuAction, MenuDivider } from '../Menu/Menu'
import { MetaItem } from '../MetaItem/MetaItem'
import { TitleField } from '../TitleField/TitleField'
import { Tooltip, TooltipGroup } from '../Tooltip/Tooltip'
import styles from './TranscriptHeader.module.css'

type TranscriptHeaderProps = Omit<ComponentPropsWithRef<'header'>, 'title' | 'children'> & {
  title: string
  date?: string
  language?: string
  // The bar that stays at the top while the list scrolls under it.
  sticky?: boolean
  // The bar only: what a job of the recording is doing now, after the title.
  status?: ReactNode
  // Gets what was typed; checking it is up to the caller.
  // Without it the title is plain text, as for a new file in the queue.
  onRename?: (title: string) => void
  // In More; without it there is no such item, as for a new file in the queue.
  onDelete?: () => void
  // Copies the whole transcript; without it there is nothing to copy and the button is disabled.
  onCopy?: () => void
  // The recording is in Pinned: the button is Unpin, pressed.
  pinned?: boolean
  // Pin or Unpin; without it there is no recording to pin and the button is disabled.
  onTogglePin?: () => void
  // The menu of Export: the formats to save in and the options. Without it there is
  // nothing to save and the button is disabled.
  exporting?: Omit<ExportSheetProps, 'trigger'>
  // In More: transcribe the recording again; without it there is no such item.
  onTranscribeAgain?: () => void
  // In More, for a recording without speakers: find them, keeping the text.
  onIdentifySpeakers?: () => void
  // The recording has a job in the queue: neither can start another.
  inQueue?: boolean
  // In More, first: the items of the recording's job in the queue.
  jobMenu?: ReactNode
  // The calendar event the recording is linked to, by the date; a click shows it with
  // Change event and Unlink.
  event?: RecordingEvent | null
  // Without an event: Link to event by the date. Without it there is no such button, as
  // for a new file in the queue.
  onLinkEvent?: () => void
  onChangeEvent?: () => void
  onUnlinkEvent?: () => void
  // For a story: the field without a click.
  initialRenaming?: boolean
}

// The header stands at the top of the transcript: its tooltips hang below.
const Action = ({ label, ...props }: IconButtonProps) => (
  <Tooltip text={label} placement="below">
    <IconButton label={label} {...props} />
  </Tooltip>
)

type ActionsProps = Pick<TranscriptHeaderProps, 'onDelete' | 'onCopy' | 'pinned' | 'onTogglePin' | 'exporting' | 'onTranscribeAgain' | 'onIdentifySpeakers' | 'inQueue' | 'jobMenu'>

// A disabled button gets no pointer events, so Copy transcript and Export have no tooltip with nothing to copy or save.
const Actions = ({ onDelete, onCopy, pinned = false, onTogglePin, exporting, onTranscribeAgain, onIdentifySpeakers, inQueue, jobMenu }: ActionsProps) => (
  <TooltipGroup>
    <div className={styles.actions}>
      <Action icon="pin" label={pinned ? 'Unpin' : 'Pin'} selected={pinned} disabled={!onTogglePin} onClick={onTogglePin} />
      <Action icon="copy" label="Copy transcript" disabled={!onCopy} onClick={onCopy} />
      {exporting
        ? <ExportSheet {...exporting} trigger={<Tooltip text="Export" placement="below"><IconButton icon="export" label="Export" /></Tooltip>} />
        : <Action icon="export" label="Export" disabled />}
      <Menu align="end" trigger={<Tooltip text="More" placement="below"><IconButton icon="more" label="More" /></Tooltip>}>
        {jobMenu}
        {onTranscribeAgain && (
          <MenuAction icon="retry" disabled={inQueue} meta={inQueue ? 'In the queue' : undefined} onSelect={onTranscribeAgain}>Transcribe again</MenuAction>
        )}
        {onIdentifySpeakers && (
          <MenuAction icon="speakers" disabled={inQueue} meta={inQueue ? 'In the queue' : undefined} onSelect={onIdentifySpeakers}>Identify speakers</MenuAction>
        )}
        {(jobMenu || onTranscribeAgain || onIdentifySpeakers) && onDelete && <MenuDivider />}
        {onDelete && <MenuAction icon="delete" onSelect={onDelete}>Delete recording</MenuAction>}
      </Menu>
    </div>
  </TooltipGroup>
)

// The event of a recording by its date, or Link to event.
function EventButton({ event, onLinkEvent, onChangeEvent, onUnlinkEvent }: Pick<TranscriptHeaderProps, 'event' | 'onLinkEvent' | 'onChangeEvent' | 'onUnlinkEvent'>) {
  const [open, setOpen] = useState(false)
  if (event) {
    const then = (action?: () => void) => () => { setOpen(false); action?.() }
    return (
      <EventPopover event={event} open={open} onOpenChange={setOpen} onChangeEvent={then(onChangeEvent)} onUnlink={then(onUnlinkEvent)}>
        <Popover.Trigger asChild>
          <Tooltip text={event.title} placement="below" whenCut>
            <button type="button" className={styles.event} aria-label={`Event: ${event.title}`}>
              <Icon name="calendar" />
              <span className={styles.eventTitle}>{event.title}</span>
            </button>
          </Tooltip>
        </Popover.Trigger>
      </EventPopover>
    )
  }
  if (!onLinkEvent) return null
  return (
    <button type="button" className={styles.event} onClick={onLinkEvent}>
      <Icon name="link" />
      Link to event
    </button>
  )
}

export function TranscriptHeader({
  title, date, language, sticky, status, onRename, onDelete, onCopy, pinned, onTogglePin, exporting, onTranscribeAgain, onIdentifySpeakers, inQueue, jobMenu,
  event, onLinkEvent, onChangeEvent, onUnlinkEvent, initialRenaming = false, className, ...props
}: TranscriptHeaderProps) {
  const actions = { onDelete, onCopy, pinned, onTogglePin, exporting, onTranscribeAgain, onIdentifySpeakers, inQueue, jobMenu }
  const [renaming, setRenaming] = useState(initialRenaming)
  const button = useRef<HTMLButtonElement>(null)

  if (sticky) {
    return (
      <header className={cx(styles.sticky, className)} {...props}>
        <Tooltip text={title} placement="below" whenCut><span className={styles.stickyTitle}>{title}</span></Tooltip>
        {status}
        <Actions {...actions} />
      </header>
    )
  }

  // The focus goes back to the title unless it already went somewhere else.
  const stopRenaming = () => {
    setRenaming(false)
    requestAnimationFrame(() => { if (document.activeElement === document.body) button.current?.focus() })
  }

  return (
    <header className={cx(styles.header, className)} {...props}>
      <div className={styles.topRow}>
        <button type="button" className={styles.folder} {...markNotImplemented('transcript.folder')}>
          <Icon name="folder" />
          No folder
        </button>
        <Actions {...actions} />
      </div>
      <div className={styles.titleRow}>
        <h1 className={cx(styles.title, renaming && styles.titleHidden)}>
          {onRename || initialRenaming
            ? <button ref={button} type="button" className={styles.titleButton} onClick={() => setRenaming(true)}>{title}</button>
            : <span className={styles.titleText}>{title}</span>}
        </h1>
        {renaming && (
          <TitleField
            title={title}
            label="Transcript title"
            className={styles.input}
            onDone={next => {
              if (next !== null) onRename?.(next)
              stopRenaming()
            }}
          />
        )}
      </div>
      {(date || language || event || onLinkEvent) && (
        <div className={styles.meta}>
          {date && <MetaItem icon="calendar">{date}</MetaItem>}
          <EventButton event={event} onLinkEvent={onLinkEvent} onChangeEvent={onChangeEvent} onUnlinkEvent={onUnlinkEvent} />
          {language && <MetaItem icon="globe">{language}</MetaItem>}
        </div>
      )}
    </header>
  )
}
