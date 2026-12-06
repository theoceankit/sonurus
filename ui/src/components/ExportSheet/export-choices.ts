import type { ExportSpeakerLabel } from '../../platform/electron-api'

// What goes into an export, as picked in Options and kept in the settings.
export interface ExportChoices {
  transcript: boolean
  notes: boolean
  speakers: boolean
  speakerLabel: ExportSpeakerLabel
  timestamps: boolean
  highlights: boolean
}

export interface ExportSubject {
  // The recording has turns to export.
  hasSpeech: boolean
  // Its note has something in it, saved or not.
  hasNote: boolean
}

// What an export holds for this recording. Without speech there is only the note,
// whatever Notes says; without a note there is none.
export function exportParts(choices: ExportChoices, { hasSpeech, hasNote }: ExportSubject) {
  const transcript = hasSpeech && choices.transcript
  const notes = hasNote && (choices.notes || !hasSpeech)
  return { transcript, notes, any: transcript || notes }
}
