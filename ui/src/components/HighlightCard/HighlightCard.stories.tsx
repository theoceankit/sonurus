import type { Meta, StoryObj } from '@storybook/react-vite'
import { useState } from 'react'
import { HighlightCard } from './HighlightCard'

const meta: Meta<typeof HighlightCard> = { component: HighlightCard }
export default meta

type Story = StoryObj<typeof HighlightCard>

const COMMENT = 'Check the date with Ivan.\nThe venue may not be free on Friday.'

function Shown(props: { comment: string | null; editing?: boolean; readOnly?: boolean }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const [comment, setComment] = useState(props.comment)
  return (
    <div style={{ height: 240 }}>
      <p>We ship the release <mark ref={setAnchor}>on Friday at ten</mark>, after the checks.</p>
      {anchor && (
        <HighlightCard
          anchor={anchor}
          comment={comment}
          editing={props.editing}
          readOnly={props.readOnly}
          onSaveComment={setComment}
          onDeleteComment={() => setComment(null)}
          onRemoveHighlight={() => {}}
          onClose={() => {}}
        />
      )}
    </div>
  )
}

// A click on a highlight with a comment.
export const WithComment: Story = { render: () => <Shown comment={COMMENT} /> }
// On one without: a way to add it.
export const NoComment: Story = { render: () => <Shown comment={null} /> }
// Comment on the selection bar, or Add a comment: the field.
export const Editing: Story = { render: () => <Shown comment={null} editing /> }
// Edit of a comment there is.
export const EditingComment: Story = { render: () => <Shown comment={COMMENT} editing /> }
// The recording is in the queue: read only.
export const ReadOnly: Story = { render: () => <Shown comment={COMMENT} readOnly /> }
export const ReadOnlyNoComment: Story = { render: () => <Shown comment={null} readOnly /> }
