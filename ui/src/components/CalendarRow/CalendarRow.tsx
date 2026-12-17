import { Button } from '../Button/Button'
import { Icon } from '../Icon/Icon'
import { IconButton } from '../IconButton/IconButton'
import { Menu, MenuAction } from '../Menu/Menu'
import { Tooltip } from '../Tooltip/Tooltip'
import styles from './CalendarRow.module.css'

export interface CalendarRowProps {
  name: string
  // An address Sonorus fetches, or a file it keeps a copy of.
  kind: 'url' | 'file'
  // How many events and when they were read: each its own item, without separators.
  meta: readonly string[]
  // Why the last refresh failed; the events of the one before stay.
  error?: string | null
  // A refresh asked for here is running.
  refreshing?: boolean
  onRefresh: () => void
  onRename: () => void
  // Only for a calendar of a file: choose the file again.
  onReplaceFile?: () => void
  onRemove: () => void
}

// A calendar of Settings → Integrations: what it is, when it was read, and what can be
// done with it.
export function CalendarRow({ name, kind, meta, error, refreshing = false, onRefresh, onRename, onReplaceFile, onRemove }: CalendarRowProps) {
  return (
    <div className={styles.calendarRow} role="group" aria-label={name}>
      <span className={styles.icon}><Icon name={kind === 'url' ? 'link' : 'file-text'} /></span>
      <div className={styles.info}>
        <Tooltip text={name} whenCut><span className={styles.name}>{name}</span></Tooltip>
        <div className={styles.meta}>
          {meta.filter(Boolean).map(item => <span key={item}>{item}</span>)}
        </div>
        {error && <span role="alert" className={styles.error}>Could not update: {error}</span>}
      </div>
      <div className={styles.actions}>
        <Button size="small" variant="ghost" icon="retry" loading={refreshing} onClick={onRefresh}>Refresh</Button>
        <Menu align="end" trigger={<IconButton variant="ghost" size="small" icon="more" label={`More for ${name}`} />}>
          <MenuAction icon="edit" onSelect={onRename}>Rename</MenuAction>
          {kind === 'file' && onReplaceFile && <MenuAction icon="file-text" onSelect={onReplaceFile}>Replace file</MenuAction>}
          <MenuAction icon="delete" onSelect={onRemove}>Remove</MenuAction>
        </Menu>
      </div>
    </div>
  )
}
