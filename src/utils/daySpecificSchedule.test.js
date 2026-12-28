import assert from 'node:assert/strict'
import test from 'node:test'
import { buildDaySpecificSlots } from './daySpecificSchedule.js'
import { buildTimetableColumns } from './timetableColumns.js'

const template = [
  { slot_order: 1, period_number: 1, start_time: '09:00', end_time: '10:00', is_break: false },
  { slot_order: 2, period_number: 2, start_time: '10:30', end_time: '11:30', is_break: false },
  { slot_order: 3, period_number: null, start_time: '11:30', end_time: '11:45', is_break: true },
  { slot_order: 4, period_number: 3, start_time: '11:45', end_time: '12:45', is_break: false },
  { slot_order: 5, period_number: 4, start_time: '12:45', end_time: '13:45', is_break: false },
]

test('all six days preserve the enabled break and configured times', () => {
  const slots = buildDaySpecificSlots([1, 2, 3, 4, 5, 6], template, {})
  assert.equal(slots.length, 30)
  for (const day of [1, 2, 3, 4, 5, 6]) {
    const saturdayOrWeekday = slots.filter((slot) => slot.day_of_week === day)
    assert.deepEqual(saturdayOrWeekday.map((slot) => slot.start_time), ['09:00', '10:30', '11:30', '11:45', '12:45'])
    assert.equal(saturdayOrWeekday[2].is_enabled, true)
  }
})

test('disabling Saturday break shifts only Saturday later periods earlier by exactly 15 minutes', () => {
  const enabled = { 6: { 3: false } }
  const slots = buildDaySpecificSlots([1, 2, 3, 4, 5, 6], template, enabled)
  const saturday = slots.filter((slot) => slot.day_of_week === 6)
  assert.deepEqual(saturday.map((slot) => [slot.period_number, slot.start_time, slot.end_time, slot.is_enabled]), [
    [1, '09:00', '10:00', true],
    [2, '10:30', '11:30', true],
    [null, '11:30', '11:45', false],
    [3, '11:30', '12:30', true],
    [4, '12:30', '13:30', true],
  ])
  for (const day of [1, 2, 3, 4, 5]) {
    assert.deepEqual(slots.filter((slot) => slot.day_of_week === day).map((slot) => slot.start_time), ['09:00', '10:30', '11:30', '11:45', '12:45'])
  }
  const columns = buildTimetableColumns(
    slots.filter((slot) => !slot.is_break),
    slots.filter((slot) => slot.is_break && slot.is_enabled),
  )
  const breakColumn = columns.find((column) => column.is_break)
  assert.deepEqual([...breakColumn.day_slots.keys()], [1, 2, 3, 4, 5])
  assert.deepEqual(columns.filter((column) => !column.is_break).map((column) => column.period_number), [1, 2, 3, 4])
})

test('Tuesday and multiple selected days shift independently, including disabling every day', () => {
  for (const disabledDays of [[2], [2, 6], [1, 2, 3, 4, 5, 6]]) {
    const settings = Object.fromEntries(disabledDays.map((day) => [day, { 3: false }]))
    const slots = buildDaySpecificSlots([1, 2, 3, 4, 5, 6], template, settings)
    for (const day of [1, 2, 3, 4, 5, 6]) {
      const daySlots = slots.filter((slot) => slot.day_of_week === day)
      const disabled = disabledDays.includes(day)
      assert.equal(daySlots[2].is_enabled, !disabled)
      assert.equal(daySlots[3].start_time, disabled ? '11:30' : '11:45')
      assert.equal(daySlots[4].start_time, disabled ? '12:30' : '12:45')
    }
    const columns = buildTimetableColumns(
      slots.filter((slot) => !slot.is_break),
      slots.filter((slot) => slot.is_break && slot.is_enabled),
    )
    assert.deepEqual([...(columns.find((column) => column.is_break)?.day_slots.keys() ?? [])],
      [1, 2, 3, 4, 5, 6].filter((day) => !disabledDays.includes(day)))
    if (disabledDays.length === 6) assert.equal(columns.some((column) => column.is_break), false)
  }
})

test('re-enabling the Saturday break restores original Saturday period timings', () => {
  const disabled = buildDaySpecificSlots([2, 6], template, { 2: { 3: false }, 6: { 3: false } })
  const reenabled = buildDaySpecificSlots([2, 6], template, { 2: { 3: true }, 6: { 3: false } })
  assert.deepEqual(disabled.filter((slot) => slot.day_of_week === 2).map((slot) => slot.start_time), ['09:00', '10:30', '11:30', '11:30', '12:30'])
  const tuesday = reenabled.filter((slot) => slot.day_of_week === 2)
  assert.deepEqual(tuesday.map((slot) => slot.start_time), ['09:00', '10:30', '11:30', '11:45', '12:45'])
  assert.equal(tuesday[2].is_enabled, true)
})
