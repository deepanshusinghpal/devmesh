import test from 'node:test'
import assert from 'node:assert/strict'
import { isRetryGenerationCurrent } from '../src/retry-generation.js'

test('matches an explicitly supplied current generation', () => {
  assert.equal(isRetryGenerationCurrent(0, 0), true)
  assert.equal(isRetryGenerationCurrent(2, 2), true)
})

test('rejects a queue message from an older retry generation', () => {
  assert.equal(isRetryGenerationCurrent(0, 1), false)
  assert.equal(isRetryGenerationCurrent(1, 3), false)
})

test('legacy queue messages are treated as generation zero, not current generation', () => {
  assert.equal(isRetryGenerationCurrent(undefined, 0), true)
  assert.equal(isRetryGenerationCurrent(null, 0), true)
  assert.equal(isRetryGenerationCurrent(undefined, 1), false)
})

test('rejects invalid generation values', () => {
  assert.equal(isRetryGenerationCurrent('1', 1), false)
  assert.equal(isRetryGenerationCurrent(-1, -1), false)
  assert.equal(isRetryGenerationCurrent(1, null), false)
})
