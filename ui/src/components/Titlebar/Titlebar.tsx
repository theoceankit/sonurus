import { useEffect, useRef, useState, type ReactNode } from 'react'
import { cx } from '../../styles/cx'
import { IconButton, type IconButtonProps } from '../IconButton/IconButton'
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
  // Every tool off, as while the app starts and nothing it opens could work yet.
  disabled?: boolean
  className?: string
}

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
export function Titlebar({ sidebarOpen = true, onToggleSidebar, canGoBack = false, canGoForward = false, onBack, onForward, inspectorOpen = true, onOpenInspector, onNewTranscription, onOpenSettings, onOpenSpeakers, status, search, disabled = false, className }: TitlebarProps) {
  // aria-disabled, as Back and Forward: the buttons stay in the tab order and keep their tooltips.
  const off = (handler?: () => void) => (disabled ? { 'aria-disabled': true as const } : { onClick: handler })
  return (
    <header className={cx(styles.titlebar, className)}>
      <div className={styles.brand}>
        <TooltipGroup>
          <span className={styles.nav}>
            <Tool icon="sidebar-toggle" label="Toggle sidebar" aria-expanded={sidebarOpen} {...off(onToggleSidebar)} />
            <Tool icon="arrow-left" label="Back" aria-disabled={disabled || !canGoBack || undefined} onClick={canGoBack && !disabled ? onBack : undefined} />
            <Tool icon="arrow-right" label="Forward" aria-disabled={disabled || !canGoForward || undefined} onClick={canGoForward && !disabled ? onForward : undefined} />
          </span>
        </TooltipGroup>
        <span className={styles.spacer} />
        <Tool icon="add" label="New recording" {...off(onNewTranscription)} />
      </div>
      <div className={styles.search}>{search}</div>
      <div className={styles.actions}>
        {status}
        <TooltipGroup>
          <span className={styles.nav}>
            <Tool icon="speakers" label="Speakers" {...off(onOpenSpeakers)} />
            <Tool icon="settings" label="Settings" {...off(onOpenSettings)} />
            <ShowInspector shown={!inspectorOpen} onOpen={onOpenInspector} />
          </span>
        </TooltipGroup>
      </div>
    </header>
  )
}
