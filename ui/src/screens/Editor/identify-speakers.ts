import { useCallback } from 'react'
import { useIdentifySpeakers, useModels } from '../../api/queries'
import type { ModelInfo, Transcript } from '../../api/types'
import { toast } from '../../components/Toast/toast-store'
import { spokenLanguageName } from '../../transcribe/languages'
import { DIARIZATION_MISSING } from '../../transcribe/IdentifySpeakers'
import { missingAlignmentModel } from '../../transcribe/models'
import { useSettingsDialog } from '../Settings/SettingsProvider'

// What Identify speakers needs and is not installed, with the section of Settings
// where it is downloaded: the diarization model (it comes with the app, so only a
// broken installation lacks it, and nothing can be downloaded), then the alignment
// model of the recording's language. Null when nothing is missing, and while models
// are not known.
export type IdentifyMissing = { message: string; section: 'alignment' | null }

export function identifyMissing(models: readonly ModelInfo[] | undefined, language: string): IdentifyMissing | null {
  if (!models) return null
  if (!models.some(model => model.kind === 'diarization' && model.installed)) {
    return { message: DIARIZATION_MISSING, section: null }
  }
  if (missingAlignmentModel(language, models)) {
    return { message: `Needs the alignment model for ${spokenLanguageName(language)}`, section: 'alignment' }
  }
  return null
}

// What the first of these languages that needs a model is missing.
export function identifyMissingIn(models: readonly ModelInfo[] | undefined, languages: readonly string[]): IdentifyMissing | null {
  for (const language of new Set(languages)) {
    const missing = identifyMissing(models, language)
    if (missing) return missing
  }
  return null
}

type Recording = Pick<Transcript, 'id' | 'language'>

// Identify speakers of recordings transcribed without them, one or several selected in
// the sidebar: their text stays, jobs in the queue find who spoke. With a model missing
// it says which, and where to get it, and sends nothing.
export function useIdentifySpeakersOf() {
  const models = useModels()
  const identify = useIdentifySpeakers()
  const settingsDialog = useSettingsDialog()
  const { mutate } = identify
  const { open: openSettings } = settingsDialog
  const missingFor = useCallback((recordings: readonly Recording[]) => identifyMissingIn(models.data, recordings.map(recording => recording.language)), [models.data])
  const start = useCallback((recordings: readonly Recording[]) => {
    const missing = missingFor(recordings)
    if (missing) {
      const { section } = missing
      if (section) toast({ message: `Identify speakers: ${missing.message.toLowerCase()}`, action: { label: 'Download in Settings', onClick: () => openSettings(section) } })
      else toast({ message: `Identify speakers: ${missing.message}`, type: 'error' })
      return
    }
    mutate(recordings.map(recording => recording.id), {
      onError: error => toast({ message: `Could not identify speakers: ${error.message}`, type: 'error' }),
    })
  }, [missingFor, mutate, openSettings])
  return { start, missingFor, openSettings, pending: identify.isPending }
}

// The same for the recording open in the editor.
export function useIdentifySpeakersAction(transcript: Recording) {
  const identify = useIdentifySpeakersOf()
  const missing = identify.missingFor([transcript])
  return {
    start: () => identify.start([transcript]),
    missing,
    openSettings: () => identify.openSettings(missing?.section ?? 'alignment'),
    pending: identify.pending,
  }
}
