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

// Identify speakers of a recording transcribed without them: its text stays, a job in
// the queue finds who spoke. With a model missing it says which, and where to get it.
export function useIdentifySpeakersAction(transcript: Pick<Transcript, 'id' | 'language'>) {
  const models = useModels()
  const identify = useIdentifySpeakers()
  const settingsDialog = useSettingsDialog()
  const missing = identifyMissing(models.data, transcript.language)
  const openSettings = () => settingsDialog.open(missing?.section ?? 'alignment')
  const start = () => {
    if (missing) {
      if (missing.section) toast({ message: `Identify speakers: ${missing.message.toLowerCase()}`, action: { label: 'Download in Settings', onClick: openSettings } })
      else toast({ message: `Identify speakers: ${missing.message}`, type: 'error' })
      return
    }
    identify.mutate(transcript.id, {
      onError: error => toast({ message: `Could not identify speakers: ${error.message}`, type: 'error' }),
    })
  }
  return { start, missing, openSettings, pending: identify.isPending }
}
