import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequestGate } from './branchScopedData.js'
import {
  assertSectionBelongsToBranch,
  scopeClassroomAssignmentData,
  scopeFixedActivities,
  validateSubjectOverrideCapacity,
} from './classroomBranchLogic.js'

const sections = [
  { id: 'cse-a', branch_id: 'cse', fixed_classroom_id: 'room-cse' },
  { id: 'me-a', branch_id: 'me', fixed_classroom_id: 'room-me' },
]
const classrooms = [
  { id: 'room-cse', room_code: 'R1' },
  { id: 'room-me', room_code: 'R2' },
]

test('only selected-branch sections appear in classroom assignments', () => {
  const scoped = scopeClassroomAssignmentData({ sections, classrooms }, 'cse')
  assert.deepEqual(scoped.sections.map(({ id }) => id), ['cse-a'])
})

test('classroom inventory remains shared and unchanged across branch scopes', () => {
  const cseView = scopeClassroomAssignmentData({ sections, classrooms }, 'cse')
  const meView = scopeClassroomAssignmentData({ sections, classrooms }, 'me')
  assert.equal(cseView.classrooms, classrooms)
  assert.equal(meView.classrooms, classrooms)
  assert.deepEqual(cseView.classrooms, meView.classrooms)
})

test('existing fixed classroom assignments remain intact when switching branches', () => {
  const cseView = scopeClassroomAssignmentData({ sections, classrooms }, 'cse')
  const meView = scopeClassroomAssignmentData({ sections, classrooms }, 'me')
  assert.equal(cseView.sections[0].fixed_classroom_id, 'room-cse')
  assert.equal(meView.sections[0].fixed_classroom_id, 'room-me')
  assert.equal(sections[0].fixed_classroom_id, 'room-cse')
  assert.equal(sections[1].fixed_classroom_id, 'room-me')
})

test('subject classroom overrides remain associated with their subject and capacity is checked', () => {
  const subject = { id: 'sub-cse', branch_id: 'cse', year_of_study: 2, semester_number: 1, classroom_id: 'lab-cse' }
  const targetSections = [{ branch_id: 'cse', year_of_study: 2, semester_number: 1, section_name: 'A', student_count: 28 }]
  assert.doesNotThrow(() => validateSubjectOverrideCapacity(subject, targetSections, { room_code: 'LAB1', capacity: 30 }))
  assert.equal(subject.classroom_id, 'lab-cse')
  assert.throws(() => validateSubjectOverrideCapacity(subject, targetSections, { room_code: 'LAB2', capacity: 20 }), /section A has 28 students/)
})

test('fixed activities are scoped through their owning section branch', () => {
  const activities = [
    { id: 'act-cse', section_id: 'cse-a' },
    { id: 'act-me', section_id: 'me-a' },
  ]
  assert.deepEqual(scopeFixedActivities(activities, sections, 'cse').map(({ id }) => id), ['act-cse'])
  assert.deepEqual(scopeFixedActivities(activities, sections, 'me').map(({ id }) => id), ['act-me'])
})

test('cross-branch section assignment and fixed-activity ownership checks are rejected', () => {
  assert.throws(() => assertSectionBelongsToBranch(sections[1], 'cse'), /does not belong to the selected branch/)
  assert.throws(() => assertSectionBelongsToBranch(null, 'cse', 'fixed activity'), /does not belong to the selected branch/)
})

test('stale classroom assignment loads cannot replace the latest branch data', () => {
  const gate = createRequestGate()
  const cseRequest = gate.begin()
  const meRequest = gate.begin()
  let shown = ''
  if (gate.isCurrent(meRequest)) shown = 'me sections'
  if (gate.isCurrent(cseRequest)) shown = 'cse sections'
  assert.equal(shown, 'me sections')
})
