import type { components } from '../schema.gen'
import type { ModelInfo } from '../types'
import { ALIGNMENT_MODELS } from '../../transcribe/languages'

// GET /models as the backend answers it: Whisper models least to most accurate,
// the diarization model (bundled: it comes with the app), then the alignment models
// with their sizes.
// The alignment models whose size is not the usual one, as in the backend catalog.
const ALIGNMENT_SIZES: Record<string, string> = {
  en: '~378 MB', es: '~378 MB', de: '~378 MB', fr: '~378 MB', it: '~378 MB', vi: '~385 MB', no: '~3.9 GB', nn: '~3.9 GB',
}

type Row = Omit<components['schemas']['TranscriptionModelInfo'], 'installed'> | Omit<components['schemas']['AlignmentModelInfo'], 'installed'>

const CATALOG: readonly Row[] = [
  { id: 'tiny', kind: 'whisper', bundled: false, name: 'Whisper Tiny', size: '39 MB', speed: '~10× realtime' },
  { id: 'base', kind: 'whisper', bundled: false, name: 'Whisper Base', size: '74 MB', speed: '~7× realtime' },
  { id: 'small', kind: 'whisper', bundled: false, name: 'Whisper Small', size: '244 MB', speed: '~4× realtime' },
  { id: 'medium', kind: 'whisper', bundled: false, name: 'Whisper Medium', size: '769 MB', speed: '~2× realtime' },
  { id: 'large-v3', kind: 'whisper', bundled: false, name: 'Whisper Large v3', size: '1.55 GB', speed: '~1× realtime' },
  { id: 'diarize', kind: 'diarization', bundled: true, name: 'Pyannote Community 1', size: '34 MB', speed: '' },
  ...ALIGNMENT_MODELS.map(({ id }) => ({ id, kind: 'alignment' as const, size: ALIGNMENT_SIZES[id] ?? '~1.3 GB' })),
]

// What a fixture client has downloaded unless told otherwise: enough to transcribe
// English.
export const DEFAULT_INSTALLED: readonly string[] = ['small', 'large-v3', 'en']

// A bundled model is installed whatever was downloaded, except in a broken
// installation, which lacks the files the app ships.
export function fixtureModels(installed: readonly string[] = DEFAULT_INSTALLED, { brokenInstall = false } = {}): ModelInfo[] {
  return CATALOG.map(model => ({
    ...model,
    installed: 'bundled' in model && model.bundled ? !brokenInstall : installed.includes(model.id),
  }) as ModelInfo)
}
