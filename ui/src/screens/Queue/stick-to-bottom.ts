import { useEffect } from 'react'

// How close to the end a scroll counts as at the end.
const SLACK_PX = 24

// Keeps a scrolled box at its end while text is added to it, as long as the user has
// not scrolled up; back at the end, it follows again.
export function useStickToBottom(box: HTMLElement | null) {
  useEffect(() => {
    if (!box) return
    let stuck = true
    const onScroll = () => { stuck = box.scrollHeight - box.scrollTop - box.clientHeight < SLACK_PX }
    const follow = () => { if (stuck) box.scrollTop = box.scrollHeight }
    const observer = new MutationObserver(follow)
    observer.observe(box, { childList: true, subtree: true, characterData: true })
    box.addEventListener('scroll', onScroll, { passive: true })
    follow()
    return () => {
      observer.disconnect()
      box.removeEventListener('scroll', onScroll)
    }
  }, [box])
}
