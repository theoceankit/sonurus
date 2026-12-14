import { useCallback, useEffect, useRef, useState } from 'react'
import { useBackendConnected, useQueueEventsSync } from './api/queries'
import type { QueueUpdate } from './api/types'
import { toast } from './components/Toast/toast-store'
import { EditorScreen, type RecordingRequest } from './screens/Editor/EditorScreen'
import { AlignmentDialog } from './screens/Queue/AlignmentDialog'
import { useQueueToasts } from './screens/Queue/queue-toasts'
import { useAlignmentDialogs } from './screens/Queue/useAlignmentDialogs'
import { RecordingProvider } from './recording/RecordingProvider'
import { SettingsProvider } from './screens/Settings/SettingsProvider'
import { useGpu } from './settings/gpu'
import { useDefaultModelSync } from './transcribe/default-model-sync'
import { useBeforeCloseBridge } from './platform/before-close'
import { useBackendReady } from './platform/backend-ready'
import { StartingScreen } from './screens/Home/StartingScreen'

// What is on the screen stays, so this is the only sign that it may be out of date.
// Not while the app restarts the backend itself to apply GPU acceleration.
function useBackendLostToast() {
  const connected = useBackendConnected()
  const { restarting } = useGpu().state
  useEffect(() => {
    if (!connected && !restarting) return toast({ message: 'Backend is not responding', type: 'error', duration: Infinity })
  }, [connected, restarting])
}

function Screens() {
  const alignment = useAlignmentDialogs()
  // A new object each time, so Open opens the recording again after the user left it.
  const [opening, setOpening] = useState<RecordingRequest | null>(null)
  const [jobDone, setJobDone] = useState<{ jobId: string; transcriptId: number } | null>(null)
  const { onQueueEvent: alignmentEvent, request: requestAlignment } = alignment
  const openRecording = useCallback((id: number) => setOpening({ id }), [])
  // The job the centre follows: done, it opens its transcript there, so no toast says it.
  // Read when the event comes, before the centre lets the job go.
  const followed = useRef<string | null>(null)
  const onFollow = useCallback((jobId: string | null) => { followed.current = jobId }, [])
  const showToast = useQueueToasts(openRecording, useCallback(() => followed.current, []))
  const onQueueEvent = useCallback((event: QueueUpdate) => {
    alignmentEvent(event)
    showToast(event)
    if (event.type === 'job_done') setJobDone({ jobId: event.job_id, transcriptId: event.transcript_id })
  }, [alignmentEvent, showToast])
  useQueueEventsSync(onQueueEvent)
  useBackendLostToast()
  useDefaultModelSync()
  useBeforeCloseBridge()
  return (
    <>
      <EditorScreen openRequest={opening} jobDone={jobDone} onFollow={onFollow} onAlignmentRequest={requestAlignment} />
      {alignment.dialog && <AlignmentDialog key={alignment.dialog.language} {...alignment.dialog} />}
    </>
  )
}

export function App() {
  // Nothing below reaches the backend before it answers: until then the window shows
  // that the app is starting, not that the backend is lost.
  const ready = useBackendReady()
  if (!ready) return <StartingScreen />
  // Recording above Settings: Delete all data waits for a recording to stop.
  return <RecordingProvider><SettingsProvider><Screens /></SettingsProvider></RecordingProvider>
}
