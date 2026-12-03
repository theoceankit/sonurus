import * as Popover from '@radix-ui/react-popover'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { ExitSignal } from '../../presence'
import { Button } from '../Button/Button'
import { IconButton } from '../IconButton/IconButton'
import { Inline } from '../Inline/Inline'
import { Stack } from '../Stack/Stack'
import { Toolbar, ToolbarDivider, ToolbarItem } from '../Toolbar/Toolbar'
import { Tooltip } from '../Tooltip/Tooltip'
import { cx } from '../../styles/cx'
import styles from './HighlightCard.module.css'

interface HighlightCardProps {
  // The highlighted piece it stands by.
  anchor: HTMLElement
  open?: boolean
  comment: string | null
  // Opens with the field of the comment, as Comment on the selection bar does.
  editing?: boolean
  // The recording is in the queue: the comment can be read, nothing changed.
  readOnly?: boolean
  // A blank comment deletes it.
  onSaveComment: (comment: string | null) => void
  onDeleteComment: () => void
  onRemoveHighlight: () => void
  onClose: () => void
  onExited?: () => void
  // Drawn in place, for a board of states.
  preview?: boolean
}

// The comment of a highlight, opened by a click on it: plain text, several lines.
// Without the field it is a bar like the one over selected text, with the comment above
// its buttons and as wide as they are.
export function HighlightCard({
  anchor, open = true, comment, editing: startEditing = false, readOnly, onSaveComment, onDeleteComment, onRemoveHighlight, onClose, onExited, preview,
}: HighlightCardProps) {
  const [editing, setEditing] = useState(startEditing && !readOnly)
  const cancel = () => {
    setEditing(false)
    // Comment on the bar made the highlight for this field: leaving it closes the card.
    if (startEditing && !comment) onClose()
  }
  const content = (
    <Popover.Content
      side="bottom"
      align="start"
      sideOffset={6}
      collisionPadding={8}
      aria-label="Highlight"
      className={cx(styles.card, editing && styles.editing)}
      // A press on the piece it stands by is the click that opened it.
      onInteractOutside={event => { if (anchor.contains(event.target as Node)) event.preventDefault() }}
      onOpenAutoFocus={event => { if (!editing) event.preventDefault() }}
      onCloseAutoFocus={event => event.preventDefault()}
      // Escape leaves the field first, then the card.
      onEscapeKeyDown={event => {
        if (!editing) return
        event.preventDefault()
        cancel()
      }}
    >
      <ExitSignal onExited={onExited} />
      {editing
        ? (
            <CommentField
              comment={comment}
              onSave={next => {
                setEditing(false)
                onSaveComment(next)
              }}
              onCancel={cancel}
              onDelete={comment
                ? () => {
                    setEditing(false)
                    onDeleteComment()
                  }
                : undefined}
            />
          )
        : (
            <>
              {comment
                ? <p className={styles.comment}>{comment}</p>
                : readOnly && <p className={cx(styles.comment, styles.empty)}>No comment</p>}
              {!readOnly && (
                <Toolbar label="Highlight" variant="flat">
                  {comment
                    ? <ToolbarItem><Button variant="toolbar" icon="edit" onClick={() => setEditing(true)}>Edit</Button></ToolbarItem>
                    : <ToolbarItem><Button variant="toolbar" icon="comment" onClick={() => setEditing(true)}>Comment</Button></ToolbarItem>}
                  <ToolbarDivider />
                  <ToolbarItem><Button variant="toolbar" icon="delete" aria-label="Remove highlight" onClick={onRemoveHighlight}>Remove</Button></ToolbarItem>
                </Toolbar>
              )}
            </>
          )}
    </Popover.Content>
  )
  return (
    <Popover.Root open={open} onOpenChange={next => { if (!next) onClose() }}>
      <Popover.Anchor virtualRef={{ current: anchor }} />
      {preview ? content : <Popover.Portal>{content}</Popover.Portal>}
    </Popover.Root>
  )
}

interface CommentFieldProps {
  comment: string | null
  onSave: (comment: string | null) => void
  onCancel: () => void
  // Only for a comment there is: the trash at the start of the buttons.
  onDelete?: () => void
}

function CommentField({ comment, onSave, onCancel, onDelete }: CommentFieldProps) {
  const [value, setValue] = useState(comment ?? '')
  const area = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    const node = area.current!
    node.focus()
    node.setSelectionRange(node.value.length, node.value.length)
  }, [])

  // Ctrl+Enter (⌘↵) saves too, as in a paragraph, without a hint for it.
  const save = () => onSave(value.trim() ? value.trim() : null)
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      save()
    }
  }

  return (
    <Stack gap={2} align="stretch" onKeyDown={onKeyDown}>
      <textarea
        ref={area}
        aria-label="Comment"
        placeholder="Add a comment"
        rows={2}
        className={styles.area}
        value={value}
        onChange={event => setValue(event.target.value)}
      />
      <Inline gap={2}>
        {onDelete && (
          <Tooltip text="Delete comment">
            <IconButton icon="delete" label="Delete comment" onClick={onDelete} />
          </Tooltip>
        )}
        <span className={styles.spacer} />
        <Button variant="secondary" size="small" onClick={onCancel}>Cancel</Button>
        <Button variant="primary" size="small" onClick={save}>Save</Button>
      </Inline>
    </Stack>
  )
}
