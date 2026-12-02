import { useEffect, useRef, type RefObject } from 'react'
import { seekOnceLoaded, type Playback } from '../../media/playback'
import type { SearchTarget } from '../../search/TitlebarSearch'
import { LOCATED_DURATION } from '../../styles/motion'
import { scaleValue } from '../../styles/scale'

const ROOM = scaleValue('--space-1')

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

// Scrolls the place to the middle of its list. A turn off screen counts with an
// estimated height until it is drawn, so the scroll is taken again once the turns
// around the place have been drawn.
function scrollToMiddle(element: HTMLElement): () => void {
  element.scrollIntoView({ block: 'center' })
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(() => element.scrollIntoView({ block: 'center' }))
  })
  return () => cancelAnimationFrame(frame)
}

// Marks a paragraph of the transcript for a moment: React leaves an attribute it
// does not render alone.
function markElement(element: HTMLElement): () => void {
  element.dataset.located = ''
  const timer = setTimeout(() => { delete element.dataset.located }, LOCATED_DURATION)
  return () => {
    clearTimeout(timer)
    delete element.dataset.located
  }
}

// Marks a block of the note for a moment. The note's editor draws its document
// again when anything inside it changes, an attribute included, so the mark is a
// box of its own over the block, in the editor's wrapper, which scrolls with it.
function markOver(find: () => HTMLElement | null, editor: Element): () => void {
  const host = editor.parentElement
  if (!host) return () => {}
  const mark = document.createElement('div')
  mark.dataset.locatedMark = ''
  mark.setAttribute('aria-hidden', 'true')
  // A step of room around the text, as a paragraph of the transcript has, but no
  // further than the wrapper, whose scroll area would cut the ring. Placed on every
  // frame while it shows: the note's panel may still settle under it.
  let frame = 0
  // The editor may draw the block anew meanwhile: it is found again each time.
  const place = () => {
    const block = find()
    if (!block) {
      frame = requestAnimationFrame(place)
      return
    }
    const box = block.getBoundingClientRect()
    const origin = host.getBoundingClientRect()
    const left = Math.max(0, box.left - origin.left - ROOM)
    const right = Math.min(host.clientWidth, box.right - origin.left + ROOM)
    Object.assign(mark.style, {
      top: `${box.top - origin.top - ROOM / 2}px`,
      left: `${left}px`,
      width: `${right - left}px`,
      height: `${box.height + ROOM}px`,
    })
    frame = requestAnimationFrame(place)
  }
  place()
  host.append(mark)
  const stop = () => {
    cancelAnimationFrame(frame)
    mark.remove()
  }
  const timer = setTimeout(stop, LOCATED_DURATION)
  return () => {
    clearTimeout(timer)
    stop()
  }
}

// Takes the editor to a hit of the search: a segment's paragraph, with the player at
// its start and not playing; a block of the note, in the note that shows; for a title,
// nothing but the recording, which the screen has opened. A jump is taken once:
// Back and Forward to its recording later show it as it was left.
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
        stops.push(scrollToMiddle(paragraph), markElement(paragraph))
        paragraph.focus({ preventScroll: true })
      }))
    } else {
      const editor = () => screen.querySelector('.ProseMirror')
      const find = () => {
        const found = editor()
        return found ? noteBlock(found, jump.block) : null
      }
      stops.push(whenThere(screen, find, block => {
        stops.push(scrollToMiddle(block))
        stops.push(markOver(find, editor()!))
      }))
    }
    return () => stops.forEach(stop => stop())
  }, [jump, shownId, root, playback])
}
