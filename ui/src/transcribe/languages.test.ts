import { expect, test } from 'vitest'
import { ALIGNMENT_MODELS, alignmentModel, apiLanguage, languageName, LANGUAGES, spokenLanguageName } from './languages'

test('languages: detect first, names for the user, auto is null to the API', () => {
  expect(LANGUAGES[0].code).toBe('auto')
  expect(languageName('ru')).toBe('Русский')
  expect(languageName('xx')).toBe('xx')
  expect(apiLanguage('auto')).toBeNull()
  expect(apiLanguage('de')).toBe('de')
})

test('alignmentModel: the catalog row, or the id alone', () => {
  expect(alignmentModel('cs')).toEqual({ id: 'cs', name: 'Czech', nativeName: 'Čeština' })
  expect(alignmentModel('xx')).toEqual({ id: 'xx', name: 'xx', nativeName: '' })
})

test('spokenLanguageName: any language Whisper may detect, in English, or the code itself', () => {
  expect(spokenLanguageName('bg')).toBe('Bulgarian')
  expect(spokenLanguageName('sw')).toBe('Swahili')
  expect(spokenLanguageName('xx')).toBe('xx')
  expect(spokenLanguageName('')).toBe('')
})
