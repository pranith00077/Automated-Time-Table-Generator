import test from 'node:test'
import assert from 'node:assert/strict'
import { configuredSectionActivitySlots, isCustomSectionActivity, isSectionActivityType, sectionActivityLabel, sectionActivityTimeOptions, SECTION_ACTIVITY_TYPES } from '../src/utils/sectionActivity.js'

test('accepts and labels each faculty-free section activity', () => {
  assert.deepEqual(SECTION_ACTIVITY_TYPES, [
    { value: 'library', label: 'Library' },
    { value: 'no_class', label: 'No Class' },
    { value: 'seminar', label: 'Seminar' },
  ])
  for (const { value, label } of SECTION_ACTIVITY_TYPES) {
    assert.equal(isSectionActivityType(value), true)
    assert.equal(sectionActivityLabel(value), label)
  }
})

test('rejects other or incorrectly cased section activity values', () => {
  assert.equal(isSectionActivityType('normal'), false)
  assert.equal(isSectionActivityType('Seminar'), false)
  assert.equal(isSectionActivityType(''), false)
})

test('custom activity time options use only the selected branch day teaching boundaries', () => {
  const scheduleFor = (branch, classCount) => Array.from({ length: classCount }, (_, index) => ({
    branch_id: branch, day_of_week: 1, slot_order: index + 1, period_number: index + 1,
    start_time: `${String(9 + index).padStart(2, '0')}:00`,
    end_time: `${String(10 + index).padStart(2, '0')}:00`, is_break: false, is_demo: false,
  }))
  const cseSlots = scheduleFor('cse', 6)
  const mechanicalSlots = scheduleFor('mech', 7)
  const disabledSlot = { ...cseSlots[0], is_enabled: false }
  assert.equal(sectionActivityTimeOptions(cseSlots, 1).starts.length, 6)
  assert.deepEqual(sectionActivityTimeOptions([disabledSlot], 1).starts, [])
  assert.equal(sectionActivityTimeOptions(mechanicalSlots, 1).ends.length, 7)
  assert.deepEqual(sectionActivityTimeOptions(cseSlots, 1, '11:00').ends, ['12:00', '13:00', '14:00', '15:00'])
  assert.deepEqual(sectionActivityTimeOptions(cseSlots, 2).starts, [])
})

test('custom activity ranges require increasing configured boundaries and skip breaks', () => {
  const slots = [
    { day_of_week: 1, slot_order: 1, period_number: 1, start_time: '09:00', end_time: '10:00', is_break: false },
    { day_of_week: 1, slot_order: 2, period_number: 2, start_time: '10:00', end_time: '11:00', is_break: false },
    { day_of_week: 1, slot_order: 3, period_number: null, start_time: '11:00', end_time: '11:15', is_break: true },
    { day_of_week: 1, slot_order: 4, period_number: 3, start_time: '11:15', end_time: '12:15', is_break: false },
    { day_of_week: 1, slot_order: 5, period_number: 4, start_time: '12:15', end_time: '13:15', is_break: false },
    { day_of_week: 1, slot_order: 6, period_number: 5, start_time: '13:15', end_time: '14:15', is_break: false, is_enabled: false },
  ]
  assert.deepEqual(configuredSectionActivitySlots(slots, 1, '09:00', '12:15').map((slot) => slot.period_number), [1, 2, 3])
  assert.deepEqual(configuredSectionActivitySlots(slots, 1, '09:15', '12:15'), [])
  assert.deepEqual(configuredSectionActivitySlots(slots, 1, '09:00', '11:10'), [])
  assert.deepEqual(configuredSectionActivitySlots(slots, 1, '12:15', '10:00'), [])
  assert.deepEqual(configuredSectionActivitySlots(slots, 1, '11:00', '12:15'), [])
})

test('custom activity names are used as labels while predefined labels stay unchanged', () => {
  assert.equal(isCustomSectionActivity({ custom_activity_id: 'custom-1', custom_activity_name: 'Project Review' }), true)
  assert.equal(isCustomSectionActivity({ custom_activity_id: null, custom_activity_name: null }), false)
  assert.equal(isCustomSectionActivity({ custom_activity_id: 'custom-1', custom_activity_name: '' }), false)
  assert.equal(sectionActivityLabel('seminar', 'Project Review'), 'Project Review')
  assert.equal(sectionActivityLabel('seminar'), 'Seminar')
  assert.equal(sectionActivityLabel('library'), 'Library')
})

test('custom activity ranges cannot skip a disabled teaching class but can cross breaks and ignore demo slots', () => {
  const slots = [
    { day_of_week: 1, slot_order: 1, period_number: 1, start_time: '09:00', end_time: '10:00', is_break: false, is_enabled: true, is_demo: false },
    { day_of_week: 1, slot_order: 2, period_number: 2, start_time: '10:00', end_time: '11:00', is_break: false, is_enabled: false, is_demo: false },
    { day_of_week: 1, slot_order: 3, period_number: null, start_time: '11:00', end_time: '11:15', is_break: true, is_enabled: false, is_demo: false },
    { day_of_week: 1, slot_order: 4, period_number: 3, start_time: '11:15', end_time: '12:15', is_break: false, is_enabled: true, is_demo: false },
    { day_of_week: 1, slot_order: 5, period_number: 4, start_time: '12:15', end_time: '13:15', is_break: false, is_enabled: true, is_demo: true },
  ]

  assert.deepEqual(configuredSectionActivitySlots(slots, 1, '09:00', '12:15'), [])
  assert.deepEqual(configuredSectionActivitySlots(slots.filter((slot) => slot.period_number !== 2), 1, '09:00', '12:15').map((slot) => slot.period_number), [1, 3])
  assert.deepEqual(sectionActivityTimeOptions(slots, 1).starts, ['09:00', '11:15'])
})
