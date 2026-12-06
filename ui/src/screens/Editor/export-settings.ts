import type { ExportChoices } from '../../components/ExportSheet/export-choices'
import type { ElectronSettings } from '../../platform/electron-api'

// The choices of the Export sheet are settings, so they stay from one export to the next.
const KEYS = {
  transcript: 'exportTranscript',
  notes: 'exportNotes',
  speakers: 'exportSpeakers',
  speakerLabel: 'exportSpeakerLabel',
  timestamps: 'exportTimestamps',
  highlights: 'exportHighlights',
} as const satisfies Record<keyof ExportChoices, keyof ElectronSettings>

export function exportChoices(settings: ElectronSettings): ExportChoices {
  return {
    transcript: settings.exportTranscript,
    notes: settings.exportNotes,
    speakers: settings.exportSpeakers,
    speakerLabel: settings.exportSpeakerLabel,
    timestamps: settings.exportTimestamps,
    highlights: settings.exportHighlights,
  }
}

export function exportSettingsPatch(change: Partial<ExportChoices>): Partial<ElectronSettings> {
  return Object.fromEntries(Object.entries(change).map(([key, value]) => [KEYS[key as keyof ExportChoices], value]))
}
