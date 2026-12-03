import { expect, test } from 'vitest'
import { downloadFailure, downloadFailureText } from './download-errors'

test('each code has its own words', () => {
  expect(downloadFailureText('network')).toBe('No connection to HuggingFace. Check the internet connection and try again.')
  expect(downloadFailureText('failed')).toBe('The download did not finish. Try again.')
})

test('a code it does not know, or none, is failed', () => {
  expect(downloadFailure('network')).toBe('network')
  // Codes of earlier backends, which sent a token.
  expect(downloadFailure('no_token')).toBe('failed')
  expect(downloadFailure('no_access')).toBe('failed')
  expect(downloadFailure('disk_full')).toBe('failed')
  expect(downloadFailure(undefined)).toBe('failed')
})
