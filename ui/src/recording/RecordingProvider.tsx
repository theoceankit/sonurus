import { useQueryClient } from '@tanstack/react-query'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useApi } from '../api/ApiProvider'
import { queryKeys, useQueue } from '../api/queries'
import type { LiveRecording, LiveTranscriptionState, QueueSnapshot, RecordingSource, RecordingSourceChange, RecordingSourceKind } from '../api/types'
import { toast, type ToastOptions } from '../components/Toast/toast-store'
import { PERMISSION_TOAST_MS, privacySettingsAction } from '../platform/privacy-settings'
import { settingsStore } from '../platform/settings'
import { captureStartError } from './sources'

// The backend records: the microphone and system audio, one process per track, and
// queues the recording when it stops. A window only starts, shows and stops it, so a
// recording goes on when its window is closed, and a new window shows it from the queue
// snapshot (useQueueEventsSync keeps that up; the app's root has it).

export type RecordingRequest = {
  mic: boolean
  // Null is the default microphone.
  micDeviceId: string | null
  system: boolean
  // Null when there is no source to capture: then only the microphone records.
  systemSourceId: string | null
  // For the queue job.
  title: string
  model: string | null
  language: string | null
  // Off: no speakers. On unless said.
  diarize?: boolean
}

// starting and stopping are the time the backend takes.
export type RecordingPhase = 'idle' | 'starting' | 'live' | 'stopping'

export type RecordingState = {
  phase: RecordingPhase
  // The title the recording is queued with.
  title: string
  // When it started recording, by Date.now(); null until then.
  startedAt: number | null
  // The job it becomes once stopped; null until the backend has started it.
  jobId: string | null
  // Its light pass; null when it records without one.
  live: LiveTranscriptionState | null
}

// A source of the recording as the window shows it: a change shows at once, and is
// pending while the backend has not caught up with it.
export type RecordingSourceView = RecordingSource & { pending: boolean }
export type RecordingSources = Record<RecordingSourceKind, RecordingSourceView>

type RecordingControl = RecordingState & {
  sources: RecordingSources
  start: (request: RecordingRequest) => void
  stop: () => void
  // Mute, unmute or switch a source while live; a refusal is a toast and the source
  // stays as the backend says.
  setSource: (kind: RecordingSourceKind, change: RecordingSourceChange) => void
  // The job of the last recording this window started, to open its page once it starts.
  startedHere: string | null
  // A start with the microphone on macOS has taken a while: the system's prompt for
  // the microphone is likely up, waiting for an answer.
  micPrompt: boolean
}

const IDLE: RecordingState = { phase: 'idle', title: '', startedAt: null, jobId: null, live: null }
const OFF: RecordingSourceView = { on: false, device: null, available: true, pending: false }
const NO_SOURCES: RecordingSources = { mic: OFF, system: OFF }
const NAMES: Record<RecordingSourceKind, string> = { mic: 'microphone', system: 'system audio' }

// Without a provider (a screen alone in a story or a test) nothing records.
const RecordingContext = createContext<RecordingControl>({ ...IDLE, sources: NO_SOURCES, start: () => {}, stop: () => {}, setSource: () => {}, startedHere: null, micPrompt: false })

export const useRecording = () => useContext(RecordingContext)

const platform = async () => (await window.electronAPI?.getPlatform?.().catch(() => '')) ?? ''

const message = (err: unknown) => (err instanceof Error ? err.message : String(err))

// How long a start with the microphone runs on macOS before the window says to answer
// the system's prompt: an ordinary start takes well under a second.
export const MIC_PROMPT_AFTER_MS = 2000
export const MIC_PROMPT_HINT = 'Answer the macOS prompt to allow the microphone.'
// The backend waits 2 minutes for the answer; the hint goes once the start ends.
const MIC_PROMPT_HINT_MS = 130_000

// A capture that did not start, as an error toast; one the system did not let record
// has a button that opens where to allow it, and stays longer to reach it.
async function captureErrorToast(lead: string, err: unknown): Promise<ToastOptions> {
  const { message: reason, settings } = captureStartError(err)
  const action = settings ? await privacySettingsAction(settings) : null
  const shown: ToastOptions = { message: `${lead}: ${reason}`, type: 'error' }
  return action ? { ...shown, action, duration: PERMISSION_TOAST_MS } : shown
}

const stateOf = (recording: LiveRecording): RecordingState => ({
  phase: recording.phase,
  title: recording.title,
  // The backend's clock is Unix time in seconds, on this same machine.
  startedAt: recording.started_at === null ? null : recording.started_at * 1000,
  jobId: recording.job_id,
  live: recording.live,
})

interface RecordingProviderProps {
  children: ReactNode
  // A recording already running, for a story.
  initial?: RecordingState
}

// The one live recording of the app. Above the screens, so it shows while the user
// moves between them.
export function RecordingProvider({ children, initial = IDLE }: RecordingProviderProps) {
  const api = useApi()
  const queries = useQueryClient()
  const live = useQueue().data?.recording ?? null
  // Until the backend answers: the start asked for, or a Stop pressed.
  const [starting, setStarting] = useState<string | null>(null)
  const [stopping, setStopping] = useState(false)
  const [startedHere, setStartedHere] = useState<string | null>(null)
  const [micPrompt, setMicPrompt] = useState(false)
  const promptTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const closePromptHint = useRef<(() => void) | null>(null)
  const endPrompt = useCallback(() => {
    if (promptTimer.current !== null) clearTimeout(promptTimer.current)
    promptTimer.current = null
    closePromptHint.current?.()
    closePromptHint.current = null
    setMicPrompt(false)
  }, [])
  useEffect(() => endPrompt, [endPrompt])
  // What the user asked of each source and the backend has not answered yet, shown over
  // the snapshot at once: starting a capture takes the backend up to half a second.
  const [wanted, setWanted] = useState<Partial<Record<RecordingSourceKind, RecordingSourceChange>>>({})
  const wantedRef = useRef(wanted)
  const sending = useRef<Set<RecordingSourceKind>>(new Set())

  const state: RecordingState = live
    ? { ...stateOf(live), ...(stopping && live.phase === 'live' ? { phase: 'stopping' } : {}) }
    : starting !== null ? { ...IDLE, phase: 'starting', title: starting } : initial
  const phase = useRef(state.phase)
  phase.current = state.phase

  // A Stop pressed is done with once that recording has ended; a start once it shows.
  useEffect(() => {
    if (!live) setStopping(false)
    else setStarting(null)
  }, [live])
  // The prompt is answered once the backend says the recording is live.
  useEffect(() => {
    if (live?.phase === 'live') endPrompt()
  }, [live?.phase, endPrompt])

  // The answer of the backend is shown at once; the snapshot it also sends says the same.
  const show = useCallback((recording: LiveRecording) => {
    if (queries.getQueryData(queryKeys.queue)) {
      queries.setQueryData<QueueSnapshot>(queryKeys.queue, queue => (queue ? { ...queue, recording } : queue))
    } else {
      void queries.invalidateQueries({ queryKey: queryKeys.queue })
    }
  }, [queries])

  const start = useCallback((request: RecordingRequest) => {
    if (phase.current !== 'idle') return
    phase.current = 'starting'
    setStarting(request.title)
    // The page of the recording opens once it is live, so the hint is a toast too,
    // there until the start ends.
    if (request.mic) {
      promptTimer.current = setTimeout(() => {
        promptTimer.current = null
        void platform().then(os => {
          if (os !== 'darwin' || phase.current !== 'starting' || closePromptHint.current) return
          setMicPrompt(true)
          closePromptHint.current = toast({ message: MIC_PROMPT_HINT, duration: MIC_PROMPT_HINT_MS })
        })
      }, MIC_PROMPT_AFTER_MS)
    }
    // Live text as Settings say, at the time of the start.
    const settings = settingsStore().current()
    api.startRecording({
      mic: request.mic,
      mic_device: request.micDeviceId,
      system: request.system,
      system_source: request.systemSourceId,
      title: request.title,
      whisper_model: request.model,
      language: request.language,
      diarize: request.diarize ?? true,
      live_model: settings?.liveTranscription ? settings.liveTranscriptionModel : null,
    }).then(
      recording => {
        endPrompt()
        show(recording)
        setStartedHere(recording.job_id)
      },
      async err => {
        endPrompt()
        setStarting(null)
        toast(await captureErrorToast('Could not start recording', err))
      },
    )
  }, [api, show, endPrompt])

  const stop = useCallback(() => {
    if (phase.current !== 'live') return
    phase.current = 'stopping'
    setStopping(true)
    api.stopRecording().then(show, err => {
      setStopping(false)
      toast({ message: `Recording error: ${message(err)}`, type: 'error' })
    })
  }, [api, show])

  const want = useCallback((next: Partial<Record<RecordingSourceKind, RecordingSourceChange>>) => {
    wantedRef.current = next
    setWanted(next)
  }, [])

  // One request per source at a time; clicks meanwhile only change what is wanted, and
  // what is wanted when an answer comes is sent next, so no click is lost or reordered.
  const send = useCallback((kind: RecordingSourceKind) => {
    const change = wantedRef.current[kind]
    if (!change) {
      sending.current.delete(kind)
      return
    }
    sending.current.add(kind)
    api.setRecordingSource(kind, change).then(
      recording => {
        show(recording)
        const now = wantedRef.current[kind]
        if (now === change) {
          const { [kind]: _done, ...rest } = wantedRef.current
          want(rest)
          sending.current.delete(kind)
        } else {
          send(kind)
        }
      },
      err => {
        const { [kind]: _failed, ...rest } = wantedRef.current
        want(rest)
        sending.current.delete(kind)
        // The snapshot the backend sent says how the source was left.
        void queries.invalidateQueries({ queryKey: queryKeys.queue })
        const what = change.on ? 'turn on' : 'device' in change ? 'switch' : 'change'
        void captureErrorToast(`Could not ${what} the ${NAMES[kind]}`, err).then(toast)
      },
    )
  }, [api, show, queries, want])

  const setSource = useCallback((kind: RecordingSourceKind, change: RecordingSourceChange) => {
    if (phase.current !== 'live') return
    // The device chosen is the one to record with next time too, as in New recording.
    if ('device' in change) {
      void settingsStore().patch(kind === 'mic' ? { recordingMicDevice: change.device ?? null } : { recordingSystemDevice: change.device ?? null })
    }
    want({ ...wantedRef.current, [kind]: { ...wantedRef.current[kind], ...change } })
    if (!sending.current.has(kind)) send(kind)
  }, [send, want])

  const mic = live?.mic
  const system = live?.system
  const sources = useMemo<RecordingSources>(() => {
    const view = (source: RecordingSource | undefined, change: RecordingSourceChange | undefined): RecordingSourceView => {
      if (!source) return OFF
      if (!change) return { ...source, pending: false }
      return {
        ...source,
        on: change.on ?? source.on,
        device: 'device' in change ? change.device ?? null : source.device,
        pending: true,
      }
    }
    return { mic: view(mic, wanted.mic), system: view(system, wanted.system) }
  }, [mic, system, wanted])

  const control = useMemo(() => ({ ...state, sources, start, stop, setSource, startedHere, micPrompt }),
    [state.phase, state.title, state.startedAt, state.jobId, state.live, sources, start, stop, setSource, startedHere, micPrompt])
  return <RecordingContext.Provider value={control}>{children}</RecordingContext.Provider>
}

// Whole seconds since the recording started, counted again from its start each tick
// so that a late timer never adds up.
export function useElapsedSeconds(startedAt: number | null): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (startedAt === null) return
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [startedAt])
  return startedAt === null ? 0 : Math.max(0, Math.floor((now - startedAt) / 1000))
}
