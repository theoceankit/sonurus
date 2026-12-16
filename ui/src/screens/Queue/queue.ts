import type { QueueJob, QueueSnapshot } from '../../api/types'
import type { IconName } from '../../components/Icon/icon-names'
import { alignmentModel, spokenLanguageName } from '../../transcribe/languages'

// ── Header ─────────────────────────────────────────────────────────────────────

export function queueStateLabel(snapshot: QueueSnapshot): string {
  if (!snapshot.paused) return 'Running'
  return snapshot.paused_by_recording ? 'Paused while recording' : 'Paused'
}

// The job with the grey dot while the queue is paused: the one whose turn it is, the
// first of the queue that has not failed. A pause puts the running job back to waiting
// at its place, so it is that one.
export function pausedJobId(snapshot: QueueSnapshot): string | null {
  if (!snapshot.paused) return null
  return snapshot.jobs.find(job => job.status !== 'failed')?.id ?? null
}

export type QueueToggle = { action: 'start' | 'pause'; label: string; icon: IconName }

// The first item of a row's menu. Resume is offered during a recording too: running
// both is the user's choice.
export function queueToggle(snapshot: QueueSnapshot): QueueToggle {
  return snapshot.paused
    ? { action: 'start', label: 'Resume queue', icon: 'play' }
    : { action: 'pause', label: 'Pause queue', icon: 'pause' }
}

// ── In the title bar ───────────────────────────────────────────────────────────

// What the queue's plate in the title bar shows while the sidebar is closed: the
// queue working, standing, or holding only failed jobs. count is every job, as many
// as the rows in the sidebar.
export type QueueBadge = {
  state: 'running' | 'paused' | 'failed'
  count: number
  failed: number
  // The tooltip: what runs or why it stands, then how many wait and failed.
  hint: string
}

// Nothing without jobs, and nothing while a recording holds the queue: the
// recording's control is there instead.
export function queueBadge(snapshot: QueueSnapshot | undefined, recordings?: readonly { id: number; title: string }[]): QueueBadge | null {
  if (!snapshot || snapshot.jobs.length === 0 || snapshot.recording || snapshot.paused_by_recording) return null
  const failed = snapshot.jobs.filter(job => job.status === 'failed').length
  const running = snapshot.jobs.find(job => job.status === 'running')
  const waiting = snapshot.jobs.filter(job => job.status === 'waiting').length
  const state = failed === snapshot.jobs.length ? 'failed' : snapshot.paused ? 'paused' : 'running'
  const hint = [
    running ? `Transcribing "${jobTitle(running, recordings)}"` : state === 'paused' ? 'Transcription paused' : null,
    waiting ? `${waiting} waiting` : null,
    failed ? `${failed} failed` : null,
  ].filter(Boolean).join(', ')
  return { state, count: snapshot.jobs.length, failed, hint }
}

// ── Job card ───────────────────────────────────────────────────────────────────

// The status of a job in the centre, once it is picked in the queue. The whole error
// of a failed job is shown under it.
export function jobStatusText(job: QueueJob, snapshot: QueueSnapshot): string {
  if (job.status === 'running') return snapshot.step || 'Starting…'
  if (job.status === 'failed') {
    if (job.error_code === 'alignment_model_missing') {
      // Named as the Alignment model dialog names it.
      return `Alignment model for "${alignmentModel(job.error_language ?? '').name}" is not installed`
    }
    // No model exists for the language: the way out is another language in Transcription settings.
    if (job.error_code === 'language_not_supported') return `No alignment model for "${spokenLanguageName(job.error_language ?? '')}"`
    if (job.error_code === 'whisper_model_missing') {
      // From the error: the job's model may have been edited since it failed.
      const failedOn = /Whisper model "([^"]+)"/.exec(job.error ?? '')?.[1]
      return failedOn ? `Whisper model "${failedOn}" is not installed` : 'Whisper model is not installed'
    }
    if (job.error_code === 'diarization_model_missing') return 'Diarization model is missing, reinstall Sonorus'
    if (job.error_code === 'whisper_model_unknown') {
      const failedOn = /Whisper model "([^"]+)"/.exec(job.error ?? '')?.[1]
      return failedOn ? `Whisper model "${failedOn}" is not available` : 'Whisper model is not available'
    }
    const reason = job.error_code ? FAILURES[job.error_code] : undefined
    return reason?.status ?? (job.kind === 'identify_speakers' ? 'Identifying speakers failed' : 'Transcription failed')
  }
  if (job.kind === 'transcribe') return snapshot.paused ? 'Waiting, transcription paused' : 'Waiting in the queue'
  const what = job.kind === 'transcribe_again' ? 'Waiting to be transcribed again' : 'Waiting to identify speakers'
  return snapshot.paused ? `${what}, transcription paused` : what
}

// A job waiting or running over a finished recording holds its text and speakers
// until it replaces them. A failed one does not: the recording is as it was.
export function jobHoldsRecording(job: Pick<QueueJob, 'status'> | null): boolean {
  return job !== null && job.status !== 'failed'
}

// The title a job shows: a job over a finished recording follows the recording's
// title, which may change while the job waits.
export function jobTitle(job: QueueJob, recordings: readonly { id: number; title: string }[] | undefined): string {
  if (job.transcript_id === null) return job.title
  return recordings?.find(recording => recording.id === job.transcript_id)?.title ?? job.title
}

// Failures whose way out is the user's to take, not a download: what happened,
// what to do about it, and the job's name in the toast.
const FAILURES: Record<string, { status: string; advice: string; toast: (title: string) => string }> = {
  whisper_model_unknown: {
    status: 'Whisper model is not available',
    advice: 'Choose another model in Transcription settings.',
    toast: title => `Whisper model not available for "${title}"`,
  },
  out_of_memory: {
    status: 'Not enough video memory',
    advice: 'Close apps that use the graphics card, such as games, then retry. Or turn off the GPU in Settings.',
    toast: title => `Not enough video memory for "${title}"`,
  },
  out_of_ram: {
    status: 'Not enough memory',
    advice: 'Close other apps, then retry.',
    toast: title => `Not enough memory for "${title}"`,
  },
  audio_unreadable: {
    status: 'The file could not be read',
    advice: 'It may be damaged or not an audio file. Remove it from the queue and import the file again.',
    toast: title => `Could not read the file of "${title}"`,
  },
}

// What to do about a failed job, shown under its status; null when its status says enough.
export function jobAdvice(job: QueueJob): string | null {
  if (job.status !== 'failed' || !job.error_code) return null
  // Deleting the job over a finished recording keeps the recording; importing would make another.
  if (job.error_code === 'audio_unreadable' && job.transcript_id !== null) {
    return 'It may be damaged or not an audio file. Remove it from the queue: the recording stays as it is.'
  }
  return FAILURES[job.error_code]?.advice ?? null
}

// The toast of a job that failed for a reason with advice; null for the others.
export function failureToastMessage(errorCode: string | null, title: string): string | null {
  return (errorCode && FAILURES[errorCode]?.toast(title)) || null
}

// An imported file is a copy the backend made (sonorus-import-*); anything else is a
// live recording, and deleting it is for good.
const isImport = (job: QueueJob) => /(^|[\\/])sonorus-import-[^\\/]*$/.test(job.audio_path)

export function deleteJobPrompt(job: QueueJob, title = job.title): { title: string; body: string } {
  if (job.transcript_id !== null) {
    return {
      title: `Remove "${title}" from the queue?`,
      body: job.kind === 'identify_speakers'
        ? 'The recording stays as it is, without speakers.'
        : 'The recording stays as it is, with its text and speakers.',
    }
  }
  return {
    title: `Remove "${title}" from the queue?`,
    body: isImport(job)
      ? "The job and the app's copy of the file will be deleted. Your original file is kept."
      : 'The recording will be deleted. This cannot be undone.',
  }
}

// The question before several jobs go, without their titles: a sentence for each kind
// among them. One job asks as deleteJobPrompt(), with the title it shows.
export function deleteJobsPrompt(jobs: readonly QueueJob[], runningJobId: string | null, title?: string): { title: string; body: string } {
  if (jobs.length === 1) return deleteJobPrompt(jobs[0], title)
  const overRecordings = jobs.filter(job => job.transcript_id !== null)
  const newFiles = jobs.filter(job => job.transcript_id === null)
  const body = [
    jobs.some(job => job.id === runningJobId) && 'The transcription in progress stops.',
    newFiles.some(job => !isImport(job)) && 'New recordings among them will be deleted. This cannot be undone.',
    newFiles.some(isImport) && "For imported files, the app's copy is deleted. Your original files are kept.",
    overRecordings.length > 0 && 'Recordings already transcribed stay as they are.',
  ].filter(Boolean).join(' ')
  return { title: `Remove ${jobs.length} jobs from the queue?`, body }
}

// ── Order ──────────────────────────────────────────────────────────────────────

export type DropPlace = 'before' | 'after'

// The order after dropping one job before or after another. Onto itself or an
// unknown id it stays as it was. The input is not changed.
export function reorderJobIds(ids: readonly string[], draggedId: string, targetId: string, place: DropPlace): string[] {
  if (draggedId === targetId || !ids.includes(draggedId) || !ids.includes(targetId)) return [...ids]
  const rest = ids.filter(id => id !== draggedId)
  const at = rest.indexOf(targetId) + (place === 'after' ? 1 : 0)
  return [...rest.slice(0, at), draggedId, ...rest.slice(at)]
}

// The jobs of a snapshot in an order sent to the backend and not answered yet, so a
// moved job does not jump back while the request is on its way. A job gone since
// drops out; one added since comes last, in the snapshot's order.
export function applyOrder(jobs: readonly QueueJob[], order: readonly string[] | null): readonly QueueJob[] {
  if (!order) return jobs
  const byId = new Map(jobs.map(job => [job.id, job]))
  const placed = order.flatMap(id => byId.get(id) ?? [])
  const known = new Set(order)
  return [...placed, ...jobs.filter(job => !known.has(job.id))]
}

// Where a dragged card lands next to the card under the pointer.
export function dropPlace(rect: { top: number; height: number }, clientY: number): DropPlace {
  return clientY < rect.top + rect.height / 2 ? 'before' : 'after'
}

// The order with one job a step up or down (Alt+Up and Alt+Down): past its neighbour
// among the jobs given, by default all of them, the others staying where they are. null
// when it cannot move that way.
export function moveJob(ids: readonly string[], jobId: string, step: -1 | 1, among: readonly string[] = ids): string[] | null {
  const neighbour = among[among.indexOf(jobId) + step]
  if (!among.includes(jobId) || neighbour === undefined) return null
  return reorderJobIds(ids, jobId, neighbour, step < 0 ? 'before' : 'after')
}
