import { useRecordingText } from '../api/queries'
import type { LiveTranscriptionState } from '../api/types'
import { PartialTranscript, type TextPiece } from '../components/PartialTranscript/PartialTranscript'
import type { LiveRecordingPhase } from '../components/LiveRecordingRow/LiveRecordingRow'
import { formatRecordingDate } from '../screens/Editor/transcript'
import { QueueJobView } from '../screens/Queue/QueueJobView'
import { MIC_PROMPT_HINT, useElapsedSeconds, useRecording } from './RecordingProvider'
import { formatElapsed } from './sources'

const STATUS: Record<LiveRecordingPhase, string> = { starting: 'Starting', live: 'Recording', stopping: 'Stopping' }

// What the page says of its live text, under the status, while there is none to show.
export function liveTextNote(live: LiveTranscriptionState | null, hasText: boolean): string | null {
  if (live === null) return 'Live text is off. The text will be here once the recording is transcribed.'
  switch (live.state) {
    case 'model_missing':
      return 'The model for live text is not downloaded, so the text will be here once the recording is transcribed.'
    case 'failed':
      // The backend's own sentence, as "Live transcription stopped: …".
      return `${live.error ?? 'Live transcription stopped'}. The recording goes on, and its text will be here once it is transcribed.`
    case 'starting':
      return hasText ? null : 'Getting live text ready…'
    case 'on':
      return null
  }
}

interface LiveRecordingViewProps {
  title: string
  phase: LiveRecordingPhase
  // When it started, as formatRecordingDate() gives it.
  date?: string
  elapsed?: string | null
  live: LiveTranscriptionState | null
  text: readonly TextPiece[]
  // Starting on macOS, the system's prompt for the microphone waits for an answer.
  micPrompt?: boolean
}

// The page of the recording in progress, laid out as a new file in the queue: its
// header, what it is doing, and its text as the light pass makes it.
export function LiveRecordingView({ title, phase, date, elapsed, live, text, micPrompt = false }: LiveRecordingViewProps) {
  return (
    <QueueJobView
      title={title}
      date={date}
      job={{
        status: 'running',
        statusText: STATUS[phase],
        elapsed: phase === 'live' ? elapsed : null,
        advice: phase === 'starting' && micPrompt
          ? MIC_PROMPT_HINT
          : liveTextNote(live, text.length > 0),
      }}
    >
      {text.length > 0 ? <PartialTranscript pieces={text} /> : undefined}
    </QueueJobView>
  )
}

// The centre for the recording in progress, from the provider and WS /ws/queue.
export function LiveRecordingPanel() {
  const { phase, title, startedAt, live, micPrompt } = useRecording()
  const elapsed = formatElapsed(useElapsedSeconds(startedAt))
  const text = useRecordingText()
  if (phase === 'idle') return null
  return (
    <LiveRecordingView
      title={title}
      phase={phase}
      date={startedAt === null ? undefined : formatRecordingDate(new Date(startedAt).toISOString())}
      elapsed={elapsed}
      live={live}
      text={text}
      micPrompt={micPrompt}
    />
  )
}
