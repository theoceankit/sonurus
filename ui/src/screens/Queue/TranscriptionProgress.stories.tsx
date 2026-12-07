import type { Meta, StoryObj } from '@storybook/react-vite'
import { useEffect, useState } from 'react'
import { PartialTranscript, type TextPiece } from '../../components/PartialTranscript/PartialTranscript'
import { Player } from '../../components/Player/Player'
import { QueueRow } from '../../components/QueueRow/QueueRow'
import { SectionHeader } from '../../components/SectionHeader/SectionHeader'
import { Stack } from '../../components/Stack/Stack'
import type { JobProgressState } from '../../api/types'
import { elapsedText, remainingShort } from './progress'
import { QueueJobView } from './QueueJobView'
import { useSmoothFraction } from './smooth-progress'
import { useStickToBottom } from './stick-to-bottom'
import styles from './TranscriptionProgress.stories.module.css'

// Design of the progress of a running job: its row in the queue, the centre once it
// is picked, and the player's waveform. A job of a 24-minute recording plays through
// its steps in 3½ minutes, as a real one would; the stories without play stop at one
// moment.

const AUDIO = 24 * 60

// The steps of the job, in seconds of a job that takes 3½ minutes.
const STEPS = [
  { until: 8, text: 'Loading models…' },
  { until: 128, text: 'Transcribing audio…' },
  { until: 148, text: 'Aligning words…' },
  { until: 198, text: 'Identifying speakers…' },
  { until: 208, text: 'Recognizing voices…' },
  { until: 212, text: 'Saving to database…' },
] as const
const JOB = STEPS[STEPS.length - 1].until
const WHISPER = { from: STEPS[0].until, to: STEPS[1].until }

const PHRASES = [
  "Okay, let's get started with the next part of the agenda.",
  'Right, and so far nobody has reported a crash after the release we shipped on Friday.',
  'Files over two hours took a long time to copy before the job even started, so we looked at that first.',
  'I would like to fix that before the big redesign.',
  'Let me check the numbers and get back to you by Friday.',
  'That matches what I saw in the queue, although the second run was a lot faster than the first one, and I am not sure why yet.',
  'Great, thanks.',
  'One more thing from design: the editor and the settings page use different button styles, and we keep getting questions about which one is right.',
]

function randoms(seed: number) {
  let state = seed
  return () => {
    state = (state * 1664525 + 1013904223) % 2 ** 32
    return state / 2 ** 32
  }
}

// What Whisper gives: a piece of up to 30 seconds of speech at a time, in order.
const PIECES: TextPiece[] = (() => {
  const random = randoms(353)
  const pieces: TextPiece[] = []
  let time = 0.4
  while (time < AUDIO - 20) {
    const length = 18 + random() * 11
    const sentences = 2 + Math.floor(random() * 3)
    const text = Array.from({ length: sentences }, () => PHRASES[Math.floor(random() * PHRASES.length)]).join(' ')
    pieces.push({ start: Math.round(time * 10) / 10, end: Math.round((time + length) * 10) / 10, text })
    time += length + (random() < 0.2 ? 3 + random() * 8 : 0.6)
  }
  return pieces
})()

// Loud where someone speaks, quiet in the pauses.
const HEIGHTS = (() => {
  const random = randoms(7)
  return Array.from({ length: 120 }, (_, i) => {
    const at = ((i + 0.5) / 120) * AUDIO
    const speech = PIECES.some(p => p.start <= at && at < p.end)
    return speech ? 0.35 + 0.65 * random() : 0.04
  })
})()

const share = (at: number, { from, to }: { from: number; to: number }) => Math.max(0, Math.min(1, (at - from) / (to - from)))

function moment(at: number) {
  const step = STEPS.find(s => at < s.until) ?? STEPS[STEPS.length - 1]
  const recognized = share(at, WHISPER)
  // Pieces come two at a time (Whisper's batch).
  const shown = Math.floor((PIECES.length * recognized) / 2) * 2
  const fraction = at / JOB
  const progress: JobProgressState = {
    fraction,
    elapsed: at,
    remaining: fraction < 0.05 || at < 20 ? null : JOB - at,
  }
  return { step: step.text, elapsed: elapsedText(at), pieces: PIECES.slice(0, shown), whisperRunning: at < WHISPER.to, progress }
}

interface Args {
  // Seconds into the job.
  at: number
  // Plays the job through, as fast as a real one.
  play: boolean
  view: 'job' | 'transcribe-again'
}

function useJobTime(at: number, play: boolean) {
  const [now, setNow] = useState(at)
  useEffect(() => setNow(at), [at])
  useEffect(() => {
    if (!play) return
    const id = setInterval(() => setNow(t => (t + 1 >= JOB ? 0 : t + 1)), 1000)
    return () => clearInterval(id)
  }, [play])
  return now
}

function Window({ at, play, view }: Args) {
  const now = useJobTime(at, play)
  const m = moment(now)
  const smooth = useSmoothFraction(m.progress)
  const [scroll, setScroll] = useState<HTMLElement | null>(null)
  useStickToBottom(scroll)
  const partial = (
    <PartialTranscript
      pieces={m.pieces}
      pending={m.whisperRunning}
    />
  )
  return (
    <div className={styles.window}>
      <Stack gap={1} className={styles.sidebar}>
        <SectionHeader title="Queue" />
        <QueueRow
          title={view === 'job' ? 'Weekly product sync' : 'Customer interview'}
          status="running"
          selected={view === 'job'}
          meta={remainingShort(m.progress.remaining)}
        />
        <QueueRow title="Design review" status="waiting" />
        <QueueRow title="Planning call" status="waiting" />
      </Stack>
      {view === 'job' ? (
        <div className={styles.center}>
          <QueueJobView title="Weekly product sync" job={{ status: 'running', statusText: m.step, elapsed: m.elapsed }}>
            {partial}
          </QueueJobView>
        </div>
      ) : (
        <div className={styles.transcript}>
          <h1 className={styles.title}>Customer interview</h1>
          <div ref={setScroll} className={styles.transcriptText}>{partial}</div>
        </div>
      )}
      <div className={styles.player}>
        <Player
          state={{ currentTime: 0, duration: AUDIO, paused: true, rate: 1, volume: 1 }}
          turns={[]}
          disabled
          heights={HEIGHTS}
          processed={smooth ?? 0}
        />
      </div>
      {play && <span className={styles.controls}>{`${Math.round((now / JOB) * 100)} %`}</span>}
    </div>
  )
}

const meta: Meta<typeof Window> = {
  title: 'Screens/Queue/Transcription progress',
  component: Window,
  parameters: { layout: 'fullscreen' },
  args: { at: 60, play: false, view: 'job' },
  argTypes: {
    at: { control: { type: 'range', min: 0, max: JOB, step: 1 } },
    view: { control: 'inline-radio', options: ['job', 'transcribe-again'] },
  },
}
export default meta
type Story = StoryObj<typeof Window>

// Typing as fast as a real job brings text: two pieces every few seconds.
export const TypingAtRealSpeed: Story = { args: { at: 30, play: true } }
export const LoadingModels: Story = { args: { at: 4 } }
// The first seconds: no estimate yet, no text yet.
export const Estimating: Story = { args: { at: 14 } }
// The text laid out as turns of a speaker not worked out yet.
export const Transcribing: Story = { args: { at: 70 } }
// The text is all there; the speakers are worked out.
export const IdentifyingSpeakers: Story = { args: { at: 170 } }
// A recording transcribed again: its new text as it comes, over the recording; the
// player has the progress.
export const TranscribeAgain: Story = { args: { at: 30, play: true, view: 'transcribe-again' } }
