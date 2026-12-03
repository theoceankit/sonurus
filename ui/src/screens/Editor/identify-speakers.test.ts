import { describe, expect, test } from 'vitest'
import type { ModelInfo } from '../../api/types'
import { DIARIZATION_MISSING } from '../../transcribe/IdentifySpeakers'
import { identifyMissing, identifyMissingIn } from './identify-speakers'

const model = (id: string, kind: ModelInfo['kind'], installed: boolean) => ({ id, kind, installed }) as ModelInfo

describe('identifyMissing', () => {
  const diarization = model('diarize', 'diarization', true)
  const russian = model('ru', 'alignment', true)

  test('nothing while models are not known', () => {
    expect(identifyMissing(undefined, 'ru')).toBeNull()
  })

  test('the diarization model first, then the alignment model of the language', () => {
    expect(identifyMissing([{ ...diarization, installed: false }, { ...russian, installed: false }], 'ru'))
      .toEqual({ message: 'The diarization model is missing. Reinstall Sonorus.', section: null })
    expect(identifyMissing([diarization, { ...russian, installed: false }], 'ru'))
      .toEqual({ message: 'Needs the alignment model for Russian', section: 'alignment' })
  })

  test('nothing missing', () => {
    expect(identifyMissing([diarization, russian], 'ru')).toBeNull()
    // A language without a model of its own in the catalog needs none.
    expect(identifyMissing([diarization], 'en')).toBeNull()
  })
})

describe('identifyMissingIn', () => {
  const diarization = model('diarize', 'diarization', true)

  test('what the first language that needs a model is missing, for several recordings', () => {
    const models = [diarization, model('ru', 'alignment', false), model('de', 'alignment', false)]
    expect(identifyMissingIn(models, ['en', 'ru', 'de', 'ru'])).toEqual({ message: 'Needs the alignment model for Russian', section: 'alignment' })
    expect(identifyMissingIn(models, ['en', 'en'])).toBeNull()
    expect(identifyMissingIn([{ ...diarization, installed: false }], ['en'])).toEqual({ message: DIARIZATION_MISSING, section: null })
  })
})
