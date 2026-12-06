import * as Popover from '@radix-ui/react-popover'
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactElement, type ReactNode } from 'react'
import type { ExportFormat, ExportSpeakerLabel } from '../../platform/electron-api'
import { cx } from '../../styles/cx'
import type { IconName } from '../Icon/icon-names'
import { IconButton } from '../IconButton/IconButton'
import { Inline } from '../Inline/Inline'
import { MenuItem } from '../MenuItem/MenuItem'
import { Select } from '../Select/Select'
import { Stack } from '../Stack/Stack'
import { Toggle } from '../Toggle/Toggle'
import { markFocusGivenBack } from '../Tooltip/Tooltip'
import { exportParts, type ExportChoices, type ExportSubject } from './export-choices'
import styles from './ExportSheet.module.css'

type Page = 'formats' | 'options'

export interface ExportSheetProps extends ExportSubject {
  // The button it opens from, as Export in the header.
  trigger: ReactElement
  choices: ExportChoices
  onChange: (change: Partial<ExportChoices>) => void
  // A format was picked: the menu closes and the caller asks where to save it.
  onExport: (format: ExportFormat) => void
  // The recording has its audio, which Audio saves as an mp3, whatever Options say.
  hasAudio: boolean
  onExportAudio: () => void
  // For a story: open, on a page.
  defaultOpen?: boolean
  initialPage?: Page
}

const FORMATS: { format: ExportFormat; label: string; icon: IconName }[] = [
  { format: 'txt', label: 'Plain text', icon: 'file-text' },
  { format: 'md', label: 'Markdown', icon: 'file-markdown' },
  { format: 'json', label: 'JSON', icon: 'file-json' },
]

const SPEAKER_LABELS: { value: ExportSpeakerLabel; label: string }[] = [
  { value: 'name', label: 'Name' },
  { value: 'handle', label: 'Handle' },
]

// The menu takes the size of the page in it, and moves to the next one instead of
// jumping. A new page is a new render, measured before the paint; the observer
// catches the rest, as a font that loads late.
function AutoSize({ children }: { children: ReactNode }) {
  const inner = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState<{ width: number; height: number }>()
  const measure = () => {
    const element = inner.current
    if (!element) return
    const next = { width: element.offsetWidth, height: element.offsetHeight }
    setSize(before => (before?.width === next.width && before.height === next.height ? before : next))
  }
  useLayoutEffect(measure)
  useLayoutEffect(() => {
    const element = inner.current
    if (!element) return
    const resized = new ResizeObserver(measure)
    resized.observe(element)
    return () => resized.disconnect()
  }, [])
  return (
    <div className={styles.size} style={size}>
      <div ref={inner} className={styles.measured}>{children}</div>
    </div>
  )
}

// Up and Down move through the rows of the menu page, as in a menu.
function moveInRows(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  const rows = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
  if (rows.length === 0) return
  event.preventDefault()
  const at = rows.indexOf(document.activeElement as HTMLButtonElement)
  const step = event.key === 'ArrowDown' ? 1 : -1
  rows[(at + step + rows.length) % rows.length].focus()
}

function Row({ label, hint, off, children }: { label: string; hint?: string; off?: boolean; children: ReactNode }) {
  return (
    <Inline justify="between" align="center" gap={3} className={styles.row}>
      <Stack gap="half" className={styles.rowText}>
        <span className={cx(off && styles.off)}>{label}</span>
        {hint && <span className={styles.hint}>{hint}</span>}
      </Stack>
      {children}
    </Inline>
  )
}

// Export as a menu of formats, each a click, then Audio, the recording's sound as an
// mp3, and under a line Options, the page with what goes into a text file. Options
// slides in from the end and Back, or Escape, slides it out; the menu moves to the
// size of the page in it.
export function ExportSheet({ trigger, choices, onChange, onExport, hasAudio, onExportAudio, hasSpeech, hasNote, defaultOpen, initialPage = 'formats' }: ExportSheetProps) {
  const [open, setOpen] = useState(defaultOpen ?? false)
  const [page, setPage] = useState<Page>(initialPage)
  // The pages slide only after a click, not as the menu opens.
  const [moved, setMoved] = useState(false)
  const formats = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const settings = useRef<HTMLButtonElement>(null)
  const back = useRef<HTMLButtonElement>(null)
  const parts = exportParts(choices, { hasSpeech, hasNote })
  const transcriptOff = !parts.transcript

  const go = (next: Page) => {
    setMoved(true)
    setPage(next)
    // The focus goes where the page starts, or back to the button that left it, with
    // no tooltip, as focus given back never has.
    requestAnimationFrame(() => {
      const target = (next === 'options' ? back : settings).current
      if (!target) return
      markFocusGivenBack(target)
      target.focus()
    })
  }

  const onOpenChange = (next: boolean) => {
    setOpen(next)
    if (!next) { setPage('formats'); setMoved(false) }
  }

  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger ref={triggerRef} asChild>{trigger}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="bottom"
          align="end"
          sideOffset={4}
          collisionPadding={8}
          aria-label={page === 'options' ? 'Export options' : 'Export'}
          className={styles.sheet}
          onOpenAutoFocus={event => {
            event.preventDefault()
            // The first row that can be picked: with only the audio to save, Audio.
            if (page === 'options') back.current?.focus()
            else formats.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
          }}
          onCloseAutoFocus={() => { if (triggerRef.current) markFocusGivenBack(triggerRef.current) }}
          onEscapeKeyDown={event => { if (page === 'options') { event.preventDefault(); go('formats') } }}
        >
          <AutoSize>
            {page === 'formats' ? (
              <div key="formats" ref={formats} role="group" aria-label="Formats" className={cx(styles.menu, moved && styles.back)} onKeyDown={moveInRows}>
                <Stack gap="half">
                  {FORMATS.map(({ format, label, icon }) => (
                    <MenuItem
                      key={format}
                      icon={icon}
                      meta={`.${format}`}
                      className={styles[format]}
                      aria-label={label}
                      disabled={!parts.any}
                      onClick={() => { onOpenChange(false); onExport(format) }}
                    >
                      {label}
                    </MenuItem>
                  ))}
                  <MenuItem
                    icon="file-audio"
                    meta=".mp3"
                    aria-label="Audio"
                    className={styles.mp3}
                    disabled={!hasAudio}
                    onClick={() => { onOpenChange(false); onExportAudio() }}
                  >
                    Audio
                  </MenuItem>
                </Stack>
                <div className={styles.divider} />
                <MenuItem ref={settings} icon="settings" onClick={() => go('options')}>Options</MenuItem>
              </div>
            ) : (
              <Stack key="options" gap={3} className={cx(styles.options, moved && styles.forward)}>
                <Inline gap={2} align="center">
                  <IconButton ref={back} icon="arrow-left" label="Back" onClick={() => go('formats')} />
                  <span className={styles.title}>Options</span>
                </Inline>
                <div className={styles.group}>
                  <Row label="Transcript" hint={hasSpeech ? undefined : 'No speech in the recording'} off={!hasSpeech}>
                    <Toggle label="Transcript" checked={parts.transcript} disabled={!hasSpeech} onChange={transcript => onChange({ transcript })} />
                  </Row>
                  <Row label="Notes" hint={hasNote ? undefined : 'No notes yet'} off={!hasNote || !hasSpeech}>
                    <Toggle label="Notes" checked={parts.notes} disabled={!hasNote || !hasSpeech} onChange={notes => onChange({ notes })} />
                  </Row>
                </div>
                <div className={styles.group}>
                  <Row label="Speaker labels" off={transcriptOff}>
                    <Toggle label="Speaker labels" checked={choices.speakers} disabled={transcriptOff} onChange={speakers => onChange({ speakers })} />
                  </Row>
                  <Row label="Show speakers by" off={transcriptOff || !choices.speakers}>
                    <Select
                      aria-label="Show speakers by"
                      value={choices.speakerLabel}
                      options={SPEAKER_LABELS}
                      disabled={transcriptOff || !choices.speakers}
                      className={styles.select}
                      onValueChange={value => onChange({ speakerLabel: value as ExportSpeakerLabel })}
                    />
                  </Row>
                  <Row label="Timestamps" off={transcriptOff}>
                    <Toggle label="Timestamps" checked={choices.timestamps} disabled={transcriptOff} onChange={timestamps => onChange({ timestamps })} />
                  </Row>
                  <Row label="Highlights" off={transcriptOff}>
                    <Toggle label="Highlights" checked={choices.highlights} disabled={transcriptOff} onChange={highlights => onChange({ highlights })} />
                  </Row>
                </div>
              </Stack>
            )}
          </AutoSize>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
