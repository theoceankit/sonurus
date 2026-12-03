// Why a model download failed, in the words of the interface: the backend's error
// event says it as a code (WS /ws/models/{job_id}); its message, the exception as
// raised, stays in the backend's log. Every model the app downloads is public: no
// account or token is ever the reason.

export const DOWNLOAD_FAILURES = ['network', 'failed'] as const
export type DownloadFailure = typeof DOWNLOAD_FAILURES[number]

// A code this UI does not know yet, or none (a lost connection, a backend that would
// not start the download), is a download that did not finish.
export function downloadFailure(code: unknown): DownloadFailure {
  return DOWNLOAD_FAILURES.includes(code as DownloadFailure) ? code as DownloadFailure : 'failed'
}

const TEXTS: Record<DownloadFailure, string> = {
  network: 'No connection to HuggingFace. Check the internet connection and try again.',
  failed: 'The download did not finish. Try again.',
}

export const downloadFailureText = (failure: DownloadFailure) => TEXTS[failure]
