import test from 'node:test'
import assert from 'node:assert/strict'
import { buildDailyJobHistory } from '../src/metrics-history.js'

test('daily history fills missing dates with zero counts and preserves completed/failed totals', () => {
  const now = new Date('2026-12-23T12:00:00.000Z')
  const rows = [
    { day: new Date('2026-12-21T00:00:00.000Z'), status: 'COMPLETED', count: 4 },
    { day: new Date('2026-12-21T00:00:00.000Z'), status: 'FAILED', count: 2n },
    { day: new Date('2026-12-23T00:00:00.000Z'), status: 'COMPLETED', count: 1 },
  ]
  assert.deepEqual(buildDailyJobHistory(rows, 3, now), [
    { date: '2026-12-21', completed: 4, failed: 2 },
    { date: '2026-12-22', completed: 0, failed: 0 },
    { date: '2026-12-23', completed: 1, failed: 0 },
  ])
})

test('daily history ignores rows outside the requested window', () => {
  const now = new Date('2026-12-23T12:00:00.000Z')
  const rows = [{ day: new Date('2026-12-01T00:00:00.000Z'), status: 'FAILED', count: 9 }]
  assert.deepEqual(buildDailyJobHistory(rows, 7, now).every(day => day.failed === 0), true)
})
