import assert from 'node:assert/strict'
import test from 'node:test'
import {
  formatTimetableTime,
  formatTimetableTimeRange,
  formatTimetableSlotTiming,
  withSequentialClassLabels,
} from './timetableDisplayFormatting.js'

test('formats midnight, noon, and afternoon times in 12-hour form', () => {
  assert.deepEqual(
    ['09:00', '10:15', '12:00', '13:15', '14:30', '15:45', '17:00'].map(formatTimetableTime),
    ['9:00 AM', '10:15 AM', '12:00 PM', '1:15 PM', '2:30 PM', '3:45 PM', '5:00 PM'],
  )
})

test('time ranges share AM or PM only when both endpoints are in the same half of day', () => {
  assert.equal(formatTimetableTimeRange({ start_time: '09:00', end_time: '10:00' }), '9:00–10:00 AM')
  assert.equal(formatTimetableTimeRange({ start_time: '11:15', end_time: '12:15' }), '11:15 AM–12:15 PM')
  assert.equal(formatTimetableTimeRange({ start_time: '12:15', end_time: '13:15' }), '12:15–1:15 PM')
  assert.equal(formatTimetableTimeRange({ start_time: '14:30:00', end_time: '15:45:00' }, '-'), '2:30-3:45 PM')
})

test('class labels count teaching columns only and restart from Class 1 for each timetable', () => {
  const columns = [
    { period_number: 1, slot_order: 1, is_break: false },
    { period_number: 2, slot_order: 2, is_break: false },
    { period_number: null, slot_order: 3, is_break: true },
    { period_number: 3, slot_order: 4, is_break: false },
  ]
  assert.deepEqual(withSequentialClassLabels(columns).map((column) => column.display_label), ['Class 1', 'Class 2', 'BREAK', 'Class 3'])
  assert.equal(withSequentialClassLabels(columns)[0].display_label, 'Class 1')
})

test('uses one selected column timing when day slots contain different ranges', () => {
  const slot = {
    start_time: '12:15',
    end_time: '13:15',
    day_slots: new Map([
      [1, { start_time: '12:15', end_time: '13:15' }],
      [6, { start_time: '12:00', end_time: '13:00' }],
    ]),
  }
  assert.equal(formatTimetableSlotTiming(slot), '12:15–1:15 PM')
  assert.equal(formatTimetableSlotTiming({ day_slots: slot.day_slots }), '12:15–1:15 PM')
})
