import { expect, test } from 'vitest'
import { DEFAULT_SETTINGS } from '../../platform/settings'
import { exportChoices, exportSettingsPatch } from './export-settings'

test('the choices of the sheet are read from the settings', () => {
  expect(exportChoices({ ...DEFAULT_SETTINGS, exportNotes: true, exportSpeakerLabel: 'handle' })).toEqual({
    transcript: true, notes: true, speakers: true, speakerLabel: 'handle', timestamps: true, highlights: true,
  })
})

test('a change of a choice is saved as its setting', () => {
  expect(exportSettingsPatch({ transcript: false, notes: true })).toEqual({ exportTranscript: false, exportNotes: true })
  expect(exportSettingsPatch({ speakerLabel: 'handle', highlights: false })).toEqual({ exportSpeakerLabel: 'handle', exportHighlights: false })
})

test('the transcript is in an export by default', () => {
  expect(DEFAULT_SETTINGS.exportTranscript).toBe(true)
})
