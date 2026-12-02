import { useEffect, useRef, useState, type ReactNode } from 'react'
import { markNotImplemented } from '../../not-implemented'
import { cx } from '../../styles/cx'
import { IconButton, type IconButtonProps } from '../IconButton/IconButton'
import { SearchField } from '../SearchField/SearchField'
import { Tooltip, TooltipGroup } from '../Tooltip/Tooltip'
import styles from './Titlebar.module.css'

interface TitlebarProps {
  sidebarOpen?: boolean
  onToggleSidebar?: () => void
  // Through the recordings opened. Each button is off while there is nowhere to go:
  // aria-disabled rather than disabled, so a button pressed from the keyboard at the
  // last step keeps the focus.
  canGoBack?: boolean
  canGoForward?: boolean
  onBack?: () => void
  onForward?: () => void
  // The inspector closes from inside its panel, so only opening it is here.
  inspectorOpen?: boolean
  onOpenInspector?: () => void
  onNewTranscription?: () => void
  onOpenSettings?: () => void
  onOpenSpeakers?: () => void
  // Before the tools on the right, such as a recording in progress.
  status?: ReactNode
  // The search field in the middle, with what it opens.
  search?: ReactNode
  className?: string
}

const ignore = () => {}

const Tool = ({ label, ...props }: IconButtonProps) => (
  <Tooltip text={label} placement="below">
    <IconButton label={label} {...props} />
  </Tooltip>
)

// Shows only while the inspector is closed. When it opens the button goes back the
// way it came: it stays until its animations have finished.
function ShowInspector({ shown, onOpen }: { shown: boolean; onOpen?: () => void }) {
  const [leaving, setLeaving] = useState(false)
  const [wasShown, setWasShown] = useState(shown)
  if (shown !== wasShown) {
    setWasShown(shown)
    setLeaving(!shown)
  }
  const ref = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!leaving) return
    let gone = false
    const animations = ref.current?.getAnimations?.() ?? []
    // A cancelled animation, as when the inspector closes again at once, also ends it.
    Promise.allSettled(animations.map(a => a.finished)).then(() => { if (!gone) setLeaving(false) })
    return () => { gone = true }
  }, [leaving])
  return (
    <span className={styles.inspectorRoom} data-open={shown || undefined}>
      {(shown || leaving) && (
        <Tool
          ref={ref}
          icon="inspector"
          label="Show inspector"
          className={cx(styles.showInspector, leaving ? styles.disappear : styles.appear)}
          inert={leaving || undefined}
          onClick={onOpen}
        />
      )}
    </span>
  )
}

// The strip the window is dragged by. The system's window buttons stand over it,
// on either side: env(titlebar-area-*) in the styles keeps the controls clear of them.
export function Titlebar({ sidebarOpen = true, onToggleSidebar, canGoBack = false, canGoForward = false, onBack, onForward, inspectorOpen = true, onOpenInspector, onNewTranscription, onOpenSettings, onOpenSpeakers, status, search, className }: TitlebarProps) {
  return (
    <header className={cx(styles.titlebar, className)}>
      <div className={styles.brand}>
        <TooltipGroup>
          <span className={styles.nav}>
            <Tool icon="sidebar-toggle" label="Toggle sidebar" aria-expanded={sidebarOpen} onClick={onToggleSidebar} />
            <Tool icon="arrow-left" label="Back" aria-disabled={!canGoBack || undefined} onClick={canGoBack ? onBack : undefined} />
            <Tool icon="arrow-right" label="Forward" aria-disabled={!canGoForward || undefined} onClick={canGoForward ? onForward : undefined} />
          </span>
        </TooltipGroup>
        <span className={styles.spacer} />
        <Tool icon="add" label="New recording" onClick={onNewTranscription} />
      </div>
      {search
        ? <div className={styles.search}>{search}</div>
        : (
          <div className={styles.search} {...markNotImplemented('titlebar.search')}>
            <SearchField value="" onValueChange={ignore} readOnly placeholder="Search transcripts" aria-label="Search transcripts" shortcut={['mod', 'K']} />
          </div>
        )}
      <div className={styles.actions}>
        {status}
        <TooltipGroup>
          <span className={styles.nav}>
            <Tool icon="speakers" label="Speakers" onClick={onOpenSpeakers} />
            <Tool icon="settings" label="Settings" onClick={onOpenSettings} />
            <ShowInspector shown={!inspectorOpen} onOpen={onOpenInspector} />
          </span>
        </TooltipGroup>
      </div>
    </header>
  )
}
