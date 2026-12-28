import test from 'node:test'
import assert from 'node:assert/strict'
import { parsePeriodCount, resizePeriodList } from '../src/utils/periodCount.js'

test('accepts manually entered whole block counts from 1 through 15', () => {
  assert.equal(parsePeriodCount('1'), 1)
  assert.equal(parsePeriodCount('12'), 12)
  assert.equal(parsePeriodCount('15'), 15)
  assert.equal(parsePeriodCount(''), null)
  assert.equal(parsePeriodCount('0'), null)
  assert.equal(parsePeriodCount('16'), null)
  assert.equal(parsePeriodCount('2.5'), null)
  assert.equal(parsePeriodCount('-2'), null)
})

test('resizes the period table while preserving existing block settings and numbering', () => {
  const periods = [
    { period_number: 1, is_break: false, marker: 'keep first' },
    { period_number: 2, is_break: true, marker: 'keep second' },
  ]
  const resized = resizePeriodList(periods, 12, (period_number) => ({
    period_number,
    start_time: null,
    end_time: null,
    is_break: false,
  }))

  assert.equal(resized.length, 12)
  assert.equal(resized[0].marker, 'keep first')
  assert.equal(resized[1].marker, 'keep second')
  assert.deepEqual(resized.map((period) => period.slot_order), Array.from({ length: 12 }, (_, index) => index + 1))
  assert.deepEqual(resized.map((period) => period.period_number), [1, null, ...Array.from({ length: 10 }, (_, index) => index + 2)])
})
