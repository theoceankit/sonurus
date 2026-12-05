import { useEffect, useState, type ComponentPropsWithRef } from 'react'
import { formatClock } from '../../media/timeline'
import { cx } from '../../styles/cx'
import shimmer from '../../styles/shimmer.module.css'
import { TurnHeader } from '../TurnHeader/TurnHeader'
import styles from './PartialTranscript.module.css'

// A piece of text recognized so far, before alignment and speakers.
export interface TextPiece {
  start: number
  end: number
  text: string
}

type PartialTranscriptProps = Omit<ComponentPropsWithRef<'div'>, 'children'> & {
  pieces: readonly TextPiece[]
  // More text is on its way: a line glints under the last piece. Nothing before the
  // first one.
  pending?: boolean
  // What the line under the text says while more is on its way.
  pendingText?: string
}

const NOT_KNOWN = { kind: 'pending', name: '', color: 6 } as const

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
export function PartialTranscript({ pieces, pending, pendingText = 'Transcribing…', className, ...props }: PartialTranscriptProps) {
  const typing = useTyping(pieces)
  const shown = pieces.slice(0, typing.piece + 1)
  const typed = typing.piece >= pieces.length
  return (
    <div className={cx(styles.partialTranscript, className)} {...props}>
      {shown.map((piece, i) => (
        <div key={piece.start} className={styles.piece}>
          <TurnHeader speaker={NOT_KNOWN} time={formatClock(piece.start)} />
          <p className={styles.paragraph}>
            <span className={styles.gutter} />
            <span className={styles.text}>
              {i < typing.piece
                ? piece.text
                : words(piece.text).slice(0, typing.words).map((word, w) => <span key={w} className={styles.word}>{word}</span>)}
            </span>
          </p>
        </div>
      ))}
      {pending && typed && pieces.length > 0 && (
        <p className={styles.paragraph}>
          <span className={styles.gutter} />
          <span className={cx(styles.pending, shimmer.shimmer)}>{pendingText}</span>
        </p>
      )}
    </div>
  )
}
