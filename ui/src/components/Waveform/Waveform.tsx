import type { ComponentPropsWithRef } from 'react'
import { cx } from '../../styles/cx'
import type { SpeakerColor } from '../../styles/speaker-colors'
import { FLAT_HEIGHTS } from './bars'
import styles from './Waveform.module.css'

export type WaveformSize = 'small' | 'large'

// A bar's speaker colour, or null for a pause.
export type WaveformBar = SpeakerColor | null

type WaveformProps = Omit<ComponentPropsWithRef<'div'>, 'children'> & {
  size?: WaveformSize
  // How much has played, from 0 to 1.
  progress: number
  // Large only, one per bar. Without them all bars are pauses.
  bars?: readonly WaveformBar[]
  // Large only: the part of the audio to light up as played, from 0 to 1.
  highlight?: readonly [from: number, to: number] | null
  // Large only: the bars of one speaker, as speakerBars() gives them. These are in
  // the speaker's middle tone and the rest look like pauses, whatever has played.
  speakerBars?: readonly WaveformBar[] | null
  // One per bar, from 0 to 1 of the height, as the levels of the audio give them.
  // Without them the bars are flat.
  heights?: readonly number[]
  // Large only: the share of a running job done, from 0 to 1, in place of speakers
  // and what has played: bars up to it are in the accent, the next one pulses.
  processed?: number | null
}

function largeColor(bar: WaveformBar | undefined, played: boolean) {
  if (!bar) return 'var(--color-border-default)'
  return `var(--color-speaker-${bar}-${played ? 'mid' : 'bg'})`
}

// The bar the job works on now: the first past the share done.
function frontBar(count: number, processed: number) {
  const index = Math.floor(processed * count + 0.5)
  return index < count ? index : -1
}

export function Waveform({ size = 'large', progress, bars, highlight, speakerBars, heights, processed, className, ...props }: WaveformProps) {
  const shown = heights ?? FLAT_HEIGHTS[size]
  const front = size === 'large' && processed != null ? frontBar(shown.length, processed) : -1
  return (
    <div className={cx(styles.waveform, styles[size], className)} aria-hidden {...props}>
      {shown.map((height, i) => {
        const middle = (i + 0.5) / shown.length
        const played = middle <= progress
        const lit = played || (!!highlight && middle >= highlight[0] && middle < highlight[1])
        const background = size === 'large'
          ? processed != null ? `var(--color-${middle <= processed ? 'accent-fg' : 'border-default'})`
          : speakerBars ? largeColor(speakerBars[i], true) : largeColor(bars?.[i], lit)
          : `var(--color-${played ? 'text-primary' : 'speaker-6-mid'})`
        const style = { height: `${height * 100}%`, background: i === front ? 'var(--color-accent-fg)' : background }
        return <span key={i} className={cx(styles.bar, i === front && styles.front)} style={style} />
      })}
    </div>
  )
}
