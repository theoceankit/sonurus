import { useEffect, useRef, type RefObject } from 'react'
import { seekOnceLoaded, type Playback } from '../../media/playback'
import type { SearchTarget } from '../../search/TitlebarSearch'
import { LOCATED_DURATION } from '../../styles/motion'

// A hit of the search to show once its recording is open. Each one is a new object,
// so the same hit can be opened again.
export type SearchJump = SearchTarget & { at: number }

// How long the place is waited for: a recording just opened loads its transcript,
// and the note's editor loads the first time a note opens.
const WAIT = 5000

// Calls back with the first element find gives under root, now or as it comes.
// Returns a way to stop waiting.
function whenThere(root: HTMLElement, find: () => HTMLElement | null, then: (element: HTMLElement) => void): () => void {
  const now = find()
  if (now) {
    then(now)
    return () => {}
  }
  const observer = new MutationObserver(() => {
    const element = find()
    if (!element) return
    stop()
    then(element)
  })
  const timer = setTimeout(() => stop(), WAIT)
  const stop = () => {
    observer.disconnect()
    clearTimeout(timer)
  }
  observer.observe(root, { childList: true, subtree: true })
  return stop
}

// The text blocks of a note as search counts them: paragraphs, headings and code
// blocks with text, in their order, those of lists and quotes included.
const TEXTBLOCKS = 'p, h1, h2, h3, h4, h5, h6, pre'
export function noteBlock(editor: Element, block: number): HTMLElement | null {
  const blocks = [...editor.querySelectorAll<HTMLElement>(TEXTBLOCKS)].filter(element => element.textContent?.trim())
  return blocks[block] ?? null
}

// Scrolls the place to the middle of its list and marks it for a moment. A turn off
// screen counts with an estimated height until it is drawn, so the scroll is taken
// again once the turns around the place have been drawn.
function reveal(element: HTMLElement): () => void {
  element.scrollIntoView({ block: 'center' })
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(() => element.scrollIntoView({ block: 'center' }))
  })
  element.dataset.located = ''
  const timer = setTimeout(() => { delete element.dataset.located }, LOCATED_DURATION)
  return () => {
    cancelAnimationFrame(frame)
    clearTimeout(timer)
    delete element.dataset.located
  }
}

// Takes the editor to a hit of the search: a segment's paragraph, with the player at
// its start and not playing; a block of the note, in the note that shows; for a title,
// nothing but the recording, which the screen has opened. A jump is taken once: Back and Forward to its recording later show it as it was left.
export function useSearchJump(jump: SearchJump | null, shownId: number | null, root: RefObject<HTMLElement | null>, playback: Playback) {
  const taken = useRef<number | null>(null)
  useEffect(() => {
    const screen = root.current
    if (!jump || jump.recordingId !== shownId || !screen || taken.current === jump.at) return
    taken.current = jump.at
    if (jump.kind === 'title') return
    const stops: (() => void)[] = []
    if (jump.kind === 'segment') {
      stops.push(seekOnceLoaded(playback, jump.start))
      const selector = `[data-segment-start="${CSS.escape(String(jump.start))}"]`
      stops.push(whenThere(screen, () => screen.querySelector<HTMLElement>(selector), paragraph => {
        stops.push(reveal(paragraph))
        paragraph.focus({ preventScroll: true })
      }))
    } else {
      const find = () => {
        const editor = screen.querySelector('.ProseMirror')
        return editor ? noteBlock(editor, jump.block) : null
      }
      stops.push(whenThere(screen, find, block => stops.push(reveal(block))))
    }
    return () => stops.forEach(stop => stop())
  }, [jump, shownId, root, playback])
}
