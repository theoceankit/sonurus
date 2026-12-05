import { useRef, useState, type ComponentPropsWithRef, type ReactNode } from 'react'
import { markNotImplemented } from '../../not-implemented'
import type { ExportFormat } from '../../platform/electron-api'
import { cx } from '../../styles/cx'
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
  // The bar only: buttons of its own in place of the transcript's, as for a job.
  actions?: ReactNode
  // Gets what was typed; checking it is up to the caller.
  onRename?: (title: string) => void
  onDelete?: () => void
  // Copies the whole transcript; without it there is nothing to copy and the button is disabled.
  onCopy?: () => void
  // Saves the transcript to a file of the format picked; without it there is nothing to
  // save and the button is disabled.
  onExport?: (format: ExportFormat) => void
  // Export settings at the end of the menu of Export.
  onExportSettings?: () => void
  // In More: transcribe the recording again; without it there is no such item.
  onTranscribeAgain?: () => void
  // In More, for a recording without speakers: find them, keeping the text.
  onIdentifySpeakers?: () => void
  // The recording has a job in the queue: neither can start another.
  inQueue?: boolean
  // For a story: the field without a click.
  initialRenaming?: boolean
}

// The header stands at the top of the transcript: its tooltips hang below.
const Action = ({ label, ...props }: IconButtonProps) => (
  <Tooltip text={label} placement="below">
    <IconButton label={label} {...props} />
  </Tooltip>
)

const EXPORT_FORMATS: { format: ExportFormat; label: string; meta: string }[] = [
  { format: 'txt', label: 'Plain text', meta: '.txt' },
  { format: 'md', label: 'Markdown', meta: '.md' },
  { format: 'json', label: 'JSON', meta: '.json' },
]

type ActionsProps = Pick<TranscriptHeaderProps, 'onDelete' | 'onCopy' | 'onExport' | 'onExportSettings' | 'onTranscribeAgain' | 'onIdentifySpeakers' | 'inQueue'>

// A disabled button gets no pointer events, so Copy transcript and Export have no tooltip with no speech.
const Actions = ({ onDelete, onCopy, onExport, onExportSettings, onTranscribeAgain, onIdentifySpeakers, inQueue }: ActionsProps) => (
  <TooltipGroup>
    <div className={styles.actions}>
      <Action icon="pin" label="Pin" {...markNotImplemented('transcript.pin')} />
      <Action icon="copy" label="Copy transcript" disabled={!onCopy} onClick={onCopy} />
      <Menu align="end" size="compact" trigger={<Tooltip text="Export" placement="below"><IconButton icon="export" label="Export" disabled={!onExport} /></Tooltip>}>
        {EXPORT_FORMATS.map(({ format, label, meta }) => (
          <MenuAction key={format} meta={meta} onSelect={() => onExport?.(format)}>{label}</MenuAction>
        ))}
        <MenuDivider />
        <MenuAction icon="settings" onSelect={onExportSettings}>Export settings</MenuAction>
      </Menu>
      <Menu align="end" trigger={<Tooltip text="More" placement="below"><IconButton icon="more" label="More" /></Tooltip>}>
        {onTranscribeAgain && (
          <MenuAction icon="retry" disabled={inQueue} meta={inQueue ? 'In the queue' : undefined} onSelect={onTranscribeAgain}>Transcribe again</MenuAction>
        )}
        {onIdentifySpeakers && (
          <MenuAction icon="speakers" disabled={inQueue} meta={inQueue ? 'In the queue' : undefined} onSelect={onIdentifySpeakers}>Identify speakers</MenuAction>
        )}
        {(onTranscribeAgain || onIdentifySpeakers) && <MenuDivider />}
        <MenuAction icon="delete" onSelect={onDelete}>Delete recording</MenuAction>
      </Menu>
    </div>
  </TooltipGroup>
)

export function TranscriptHeader({
  title, date, language, sticky, status, actions: ownActions, onRename, onDelete, onCopy, onExport, onExportSettings, onTranscribeAgain, onIdentifySpeakers, inQueue,
  initialRenaming = false, className, ...props
}: TranscriptHeaderProps) {
  const actions = { onDelete, onCopy, onExport, onExportSettings, onTranscribeAgain, onIdentifySpeakers, inQueue }
  const [renaming, setRenaming] = useState(initialRenaming)
  const button = useRef<HTMLButtonElement>(null)

  if (sticky) {
    return (
      <header className={cx(styles.sticky, className)} {...props}>
        <span className={styles.stickyTitle}>{title}</span>
        {status}
        {ownActions ?? <Actions {...actions} />}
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
          <button ref={button} type="button" className={styles.titleButton} onClick={() => setRenaming(true)}>{title}</button>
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
      {(date || language) && (
        <div className={styles.meta}>
          {date && <MetaItem icon="calendar">{date}</MetaItem>}
          {language && <MetaItem icon="globe">{language}</MetaItem>}
        </div>
      )}
    </header>
  )
}
