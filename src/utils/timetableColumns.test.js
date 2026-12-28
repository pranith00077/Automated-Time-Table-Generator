import assert from 'node:assert/strict'
import test from 'node:test'
import { buildTimetableColumns } from './timetableColumns.js'

test('new schedule columns preserve break chronology without assigning breaks a teaching period', () => {
  const teaching = [
    { day_of_week: 6, slot_order: 1, period_number: 1, start_time: '09:00', end_time: '10:00' },
    { day_of_week: 6, slot_order: 2, period_number: 2, start_time: '10:30', end_time: '11:30' },
    { day_of_week: 6, slot_order: 4, period_number: 3, start_time: '11:45', end_time: '12:45' },
    { day_of_week: 6, slot_order: 6, period_number: 4, start_time: '13:45', end_time: '14:45' },
  ]
  const breaks = [
    { day_of_week: 6, slot_order: 3, period_number: null, start_time: '11:30', end_time: '11:45' },
    { day_of_week: 6, slot_order: 5, period_number: null, start_time: '12:45', end_time: '13:45' },
  ]
  const columns = buildTimetableColumns(teaching, breaks)
  assert.deepEqual(columns.map(({ slot_order, period_number, is_break }) => [slot_order, period_number, is_break]), [
    [1, 1, false], [2, 2, false], [3, null, true],
    [4, 3, false], [5, null, true], [6, 4, false],
  ])
})

test('legacy saved timetable columns keep their original chronological display', () => {
  const columns = buildTimetableColumns([
    { period_number: 1, start_time: '09:00' },
    { period_number: 2, start_time: '10:00' },
    { period_number: 3, start_time: '11:15' },
  ], [{ period_number: 9, start_time: '11:00', is_break: true }])
  assert.deepEqual(columns.map(({ is_break }) => is_break === true ? 'break' : 'teaching'), ['teaching', 'teaching', 'break', 'teaching'])
})
