import { useEffect, useState, type ComponentPropsWithRef, type ReactNode } from 'react'
import { formatClock, formatDuration } from '../../media/timeline'
import { cx } from '../../styles/cx'
import shimmer from '../../styles/shimmer.module.css'
import { TurnHeader } from '../TurnHeader/TurnHeader'
import styles from './PartialTranscript.module.css'

// A piece of text recognized so far, before alignment and speakers.
export interface TextPiece {
  start: number
  end: number
  text: string
  // A stretch left out to keep up with a live recording: no text, only its length.
  skipped?: boolean
}

type PartialTranscriptProps = Omit<ComponentPropsWithRef<'div'>, 'children'> & {
  pieces: readonly TextPiece[]
  // More text is on its way: a line glints under the last piece. Nothing before the
  // first one.
  pending?: boolean
  // What the line under the text says while more is on its way.
  pendingText?: string
  // Text of a lighter pass that the pieces have not reached yet, as a live recording's
  // text while its full transcription runs: shown after them, dimmed and whole.
  tail?: readonly TextPiece[]
}

const NOT_KNOWN = { kind: 'pending', name: '', color: 6 } as const
const NO_TAIL: readonly TextPiece[] = []

// A turn of a speaker not known yet, or the mark of a stretch left out.
function Piece({ piece, dim, children }: { piece: TextPiece; dim?: boolean; children: ReactNode }) {
  if (piece.skipped) {
    return (
      <p className={styles.paragraph}>
        <span className={styles.gutter} />
        <span className={styles.note}>Skipped {formatDuration(piece.end - piece.start)} to keep up</span>
      </p>
    )
  }
  return (
    <div className={cx(styles.piece, dim && styles.dim)}>
      <TurnHeader speaker={NOT_KNOWN} time={formatClock(piece.start)} />
      <p className={styles.paragraph}>
        <span className={styles.gutter} />
        <span className={styles.text}>{children}</span>
      </p>
    </div>
  )
}

// A word of new text at a time, as if typed. A backlog (text came faster than it is
// typed) is typed faster, a word more for every BACKLOG_WORDS waiting.
const WORD_MS = 35
const BACKLOG_WORDS = 40
// More pieces than this at once are a whole text, as a window gets on connecting
// mid-job: shown at once, as text there when it opened is. Whisper sends two at a time.
const WHOLE_PIECES = 4

const words = (text: string) => text.split(/(?<=\s)/)

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

// Where typing stands: pieces before `piece` are whole, `words` of that one are shown,
// the rest not yet. What is there when the text first shows (a window opened mid-job)
// is whole at once, and so is a whole text that comes at once; with reduced motion
// everything is.
function useTyping(pieces: readonly TextPiece[]) {
  const [at, setAt] = useState({ piece: pieces.length, words: 0 })
  // The text started over (a job run again): type from its start.
  const current = at.piece > pieces.length ? { piece: pieces.length, words: 0 } : at
  useEffect(() => {
    if (current.piece >= pieces.length) return
    if (reducedMotion() || pieces.length - current.piece > WHOLE_PIECES) {
      setAt({ piece: pieces.length, words: 0 })
      return
    }
    const id = setTimeout(() => {
      const backlog = pieces.slice(current.piece).reduce((n, p) => n + words(p.text).length, 0) - current.words
      let piece = current.piece
      let shown = current.words + 1 + Math.floor(backlog / BACKLOG_WORDS)
      while (piece < pieces.length && shown >= words(pieces[piece].text).length) {
        shown -= words(pieces[piece].text).length
        piece++
      }
      setAt({ piece, words: piece < pieces.length ? shown : 0 })
    }, WORD_MS)
    return () => clearTimeout(id)
  }, [current.piece, current.words, pieces])
  return current
}

// Text as it is recognized, laid out as the transcript will be, before its speakers
// are known: a piece is a turn of a speaker not worked out yet, with the time it
// starts at. It can be selected and copied, but neither edited nor played.
export function PartialTranscript({ pieces, pending, pendingText = 'Transcribing…', tail = NO_TAIL, className, ...props }: PartialTranscriptProps) {
  const typing = useTyping(pieces)
  const shown = pieces.slice(0, typing.piece + 1)
  const typed = typing.piece >= pieces.length
  // The lighter text from where the pieces end, once they are typed.
  const reached = pieces.length ? pieces[pieces.length - 1].end : 0
  const rest = typed ? tail.filter(piece => piece.start >= reached) : NO_TAIL
  return (
    <div className={cx(styles.partialTranscript, className)} {...props}>
      {shown.map((piece, i) => (
        <Piece key={piece.start} piece={piece}>
          {i < typing.piece
            ? piece.text
            : words(piece.text).slice(0, typing.words).map((word, w) => <span key={w} className={styles.word}>{word}</span>)}
        </Piece>
      ))}
      {rest.map(piece => (
        <Piece key={`tail-${piece.start}`} piece={piece} dim>{piece.text}</Piece>
      ))}
      {pending && typed && pieces.length + rest.length > 0 && (
        <p className={styles.paragraph}>
          <span className={styles.gutter} />
          <span className={cx(styles.pending, shimmer.shimmer)}>{pendingText}</span>
        </p>
      )}
    </div>
  )
}
