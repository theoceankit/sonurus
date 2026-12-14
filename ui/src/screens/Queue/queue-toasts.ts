import { useCallback, useEffect, useRef } from 'react'
import { useTranscripts } from '../../api/queries'
import type { QueueUpdate, TranscriptListItem } from '../../api/types'
import { toast, type ToastOptions } from '../../components/Toast/toast-store'
import { PERMISSION_TOAST_MS, privacySettingsAction, type ToastAction } from '../../platform/privacy-settings'
import { ALIGNMENT_MISSING } from './alignment'
import { failureToastMessage } from './queue'

// What the user hears about a job that ended. A job that failed on a missing
// alignment model has the Alignment model dialog instead. A finished job the centre
// follows (`followed`) opens its transcript itself, so it has no toast. systemAudioSettings:
// the button that opens where system audio recording is allowed, on an OS that has it.
export function queueEventToast(event: QueueUpdate, openRecording: (transcriptId: number) => void, followed: string | null = null,
  systemAudioSettings: ToastAction | null = null): ToastOptions | null {
  if (event.type === 'job_done') {
    if (event.job_id === followed) return null
    return { message: `"${event.title}" is ready`, action: { label: 'Open', onClick: () => openRecording(event.transcript_id) } }
  }
  if (event.type === 'job_failed' && event.error_code !== ALIGNMENT_MISSING) {
    // The advice is in the centre, once the job is picked in the queue.
    return { message: failureToastMessage(event.error_code, event.title) ?? `Transcription failed: "${event.title}"`, type: 'error' }
  }
  // The backend ran the recording; a window shows how it ended.
  if (event.type === 'recording_failed') return { message: `Recording error: ${event.error}`, type: 'error' }
  if (event.type === 'recording_source_lost') {
    const source = event.source === 'mic' ? 'The microphone was disconnected' : 'System audio was lost'
    return { message: `${source}. The recording was stopped and saved.`, type: 'error' }
  }
  // Saved and queued; macOS gives these zeros when it may not record system audio, and
  // when nothing played. A hint, so not an error, and long enough to read.
  if (event.type === 'recording_system_silent') {
    return {
      message: `No system audio was heard in "${event.title}". If something played, allow Sonorus in System Settings → `
        + 'Privacy & Security → Screen & System Audio Recording.',
      duration: PERMISSION_TOAST_MS,
      ...(systemAudioSettings ? { action: systemAudioSettings } : {}),
    }
  }
  return null
}

// A request about the queue that the backend refused: what it said, as an error.
export const refused = (error: Error) => toast({ message: error.message, type: 'error' })

const listed = (list: readonly TranscriptListItem[] | undefined, id: number) => !!list?.some(item => item.id === id)

// Shows the toasts of queue events. The toast of a finished job goes once its
// recording is no longer in the list, so Open never opens what was deleted.
export function useQueueToasts(openRecording: (transcriptId: number) => void, followed: () => string | null = () => null) {
  const list = useTranscripts().data
  const latestList = useRef(list)
  latestList.current = list
  const latestFollowed = useRef(followed)
  latestFollowed.current = followed
  // The ready toasts still showing, by recording, and whether the list has had it:
  // a recording just made may not be in a list loaded before it.
  const ready = useRef(new Map<number, { close: () => void; seen: boolean }>())
  const systemAudioSettings = useRef<ToastAction | null>(null)
  useEffect(() => {
    let current = true
    void privacySettingsAction('system-audio').then(action => { if (current) systemAudioSettings.current = action })
    return () => { current = false }
  }, [])

  useEffect(() => {
    if (!list) return
    for (const [id, shown] of ready.current) {
      if (listed(list, id)) shown.seen = true
      else if (shown.seen) {
        shown.close()
        ready.current.delete(id)
      }
    }
  }, [list])

  return useCallback((event: QueueUpdate) => {
    const options = queueEventToast(event, id => {
      const shown = ready.current.get(id)
      ready.current.delete(id)
      // In the list, or too new for it yet; not one the list has had and lost.
      if (listed(latestList.current, id) || (shown && !shown.seen)) openRecording(id)
    }, latestFollowed.current(), systemAudioSettings.current)
    if (!options) return
    const close = toast(options)
    if (event.type === 'job_done') {
      ready.current.get(event.transcript_id)?.close()
      ready.current.set(event.transcript_id, { close, seen: listed(latestList.current, event.transcript_id) })
    }
  }, [openRecording])
}
