import { Button } from '../Button/Button'
import { Toolbar, ToolbarDivider, ToolbarItem } from '../Toolbar/Toolbar'

// What the selected words can do to highlights.
export interface SelectionHighlight {
  // Some of the selected words are highlighted: Remove highlight takes the place of Highlight.
  touches: boolean
  // The recording is in the queue: its highlights cannot change.
  disabled?: boolean
  onHighlight: () => void
  onRemove: () => void
  // Highlights the words and opens the field of the comment.
  onComment: () => void
}

interface TextSelectionBarProps {
  onCopy: () => void
  // Without it there is no Quote.
  onQuote?: () => void
  // Without it there is no Highlight and no Comment.
  highlight?: SelectionHighlight
}

// What can be done with text selected in the transcript.
export function TextSelectionBar({ onCopy, onQuote, highlight }: TextSelectionBarProps) {
  return (
    <Toolbar label="Selected text">
      <ToolbarItem><Button variant="toolbar" icon="copy" onClick={onCopy}>Copy</Button></ToolbarItem>
      {onQuote && <ToolbarItem><Button variant="toolbar" icon="quote" onClick={onQuote}>Quote</Button></ToolbarItem>}
      {highlight && (
        <>
          <ToolbarDivider />
          <ToolbarItem>
            {highlight.touches
              ? <Button variant="toolbar" icon="delete" disabled={highlight.disabled} aria-label="Remove highlight" onClick={highlight.onRemove}>Remove</Button>
              : <Button variant="toolbar" icon="highlight" disabled={highlight.disabled} onClick={highlight.onHighlight}>Highlight</Button>}
          </ToolbarItem>
          <ToolbarItem>
            <Button variant="toolbar" icon="comment" disabled={highlight.disabled} onClick={highlight.onComment}>Comment</Button>
          </ToolbarItem>
        </>
      )}
    </Toolbar>
  )
}
