import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { prefersReducedMotion } from '../../presence'
import { cx } from '../../styles/cx'
import { BASE_DURATION, MOVE_DURATION, SLOW_DURATION } from '../../styles/motion'
import styles from './Reveal.module.css'

interface RevealProps {
  open: boolean
  // Long is for a large change of height, which takes the time of a panel both ways.
  travel?: 'short' | 'long'
  // One element: what is shown. It may be squeezed by the layout, as a card in a low panel.
  children: ReactNode
  // Visible lets the content out of the box once it has opened, for what moves past
  // its edges, as a row of the sidebar flying to another section. On the way it is cut.
  overflowAtRest?: 'hidden' | 'visible'
  className?: string
}

// Opens in place to the height the layout gives it, which Collapse cannot: Radix
// measures the content on its own, so content the layout squeezes would grow past its
// place and jump back. On the way the content keeps the size it has at the end it
// comes from or goes to, and is cut at the bottom rather than squeezed.
export function Reveal({ open, travel = 'short', overflowAtRest = 'hidden', children, className }: RevealProps) {
  const box = useRef<HTMLDivElement>(null)
  const [mounted, setMounted] = useState(open)
  // Open and no longer on its way.
  const [settled, setSettled] = useState(open)
  if (!open && settled) setSettled(false)
  const settle = useRef<ReturnType<typeof setTimeout>>(undefined)
  const first = useRef(true)
  if (open && !mounted) setMounted(true)

  useLayoutEffect(() => {
    const element = box.current
    if (first.current || !element) {
      first.current = false
      return undefined
    }
    const content = element.firstElementChild?.firstElementChild as HTMLElement | null
    clearTimeout(settle.current)
    if (content && !prefersReducedMotion()) {
      content.style.height = ''
      content.style.flex = ''
      let height: number
      if (open) {
        // The height at the end: laid out there once, then back to the start of the way.
        element.style.transition = 'none'
        element.style.gridTemplateRows = '1fr'
        height = content.offsetHeight
        element.style.gridTemplateRows = '0fr'
        void element.offsetHeight
        element.style.transition = ''
        element.style.gridTemplateRows = ''
      } else {
        height = content.offsetHeight
      }
      content.style.height = `${height}px`
      content.style.flex = 'none'
    }
    settle.current = setTimeout(() => {
      if (content) {
        content.style.height = ''
        content.style.flex = ''
      }
      if (open) setSettled(true)
      else setMounted(false)
    }, travel === 'long' ? MOVE_DURATION : open ? SLOW_DURATION : BASE_DURATION)
    return undefined
  }, [open])

  useLayoutEffect(() => () => clearTimeout(settle.current), [])

  if (!mounted) return null
  return (
    <div ref={box} className={cx(styles.reveal, travel === 'long' && styles.long, className)} data-open={open || undefined} data-unclipped={overflowAtRest === 'visible' && open && settled ? '' : undefined} inert={!open}>
      <div className={styles.inner}>{children}</div>
    </div>
  )
}
