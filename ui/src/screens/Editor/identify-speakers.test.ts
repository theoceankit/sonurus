import { describe, expect, test } from 'vitest'
import type { ModelInfo } from '../../api/types'
import { identifyMissing } from './identify-speakers'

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
