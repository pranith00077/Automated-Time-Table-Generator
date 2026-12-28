import test from 'node:test'
import assert from 'node:assert/strict'
import { formatTimetableSectionLabel } from '../src/utils/timetableSectionLabel.js'

test('shows branch name and section name in the timetable section selector', () => {
  assert.equal(formatTimetableSectionLabel({ id: 'section-uuid', branch_name: 'CSE', section_name: 'Section A' }), 'CSE – Section A')
  assert.equal(formatTimetableSectionLabel({ id: 'section-uuid', branch_name: 'ECE', section_name: 'Section B' }), 'ECE – Section B')
})

test('falls back to the section name when branch name is missing', () => {
  assert.equal(formatTimetableSectionLabel({ id: 'section-uuid', branch_name: null, section_name: 'Section A' }), 'Section A')
  assert.equal(formatTimetableSectionLabel({ id: 'section-uuid', branch_name: ' ', section_name: '' }), 'section-uuid')
})
