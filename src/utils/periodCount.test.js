import assert from 'node:assert/strict'
import test from 'node:test'
import { numberScheduleBlocks, resizePeriodList } from './periodCount.js'

test('teaching periods are numbered sequentially while breaks retain timeline order only', () => {
  const periods = numberScheduleBlocks([
    { start_time: '09:00', end_time: '10:00', is_break: false },
    { start_time: '10:30', end_time: '11:30', is_break: false },
    { start_time: '11:30', end_time: '11:45', is_break: true },
    { start_time: '11:45', end_time: '12:45', is_break: false },
    { start_time: '12:45', end_time: '13:45', is_break: true },
    { start_time: '13:45', end_time: '14:45', is_break: false },
  ])

  assert.deepEqual(periods.map(({ slot_order, period_number, is_break }) => [slot_order, period_number, is_break]), [
    [1, 1, false], [2, 2, false], [3, null, true],
    [4, 3, false], [5, null, true], [6, 4, false],
  ])
})

test('resizing a schedule preserves break rows and renumbers teaching periods', () => {
  const periods = resizePeriodList([
    { is_break: false }, { is_break: true }, { is_break: false },
  ], 4, (slot_order) => ({ slot_order, is_break: false }))
  assert.deepEqual(periods.map(({ slot_order, period_number, is_break }) => [slot_order, period_number, is_break]), [
    [1, 1, false], [2, null, true], [3, 2, false], [4, 3, false],
  ])
})
