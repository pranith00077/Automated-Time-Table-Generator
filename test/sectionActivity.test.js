import test from 'node:test'
import assert from 'node:assert/strict'
import { isSectionActivityType, sectionActivityLabel, SECTION_ACTIVITY_TYPES } from '../src/utils/sectionActivity.js'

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
