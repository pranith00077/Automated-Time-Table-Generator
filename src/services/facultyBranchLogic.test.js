import assert from 'node:assert/strict'
import test from 'node:test'
import {
  addFacultyBranchLocally,
  assertFacultyBranchEligibility,
  facultyAvailabilityValues,
  getFacultyBranchGroups,
  planBranchSubjectAssignments,
  removeFacultyBranchLocally,
  resetFacultyBranchView,
} from './facultyBranchLogic.js'

const faculty = [
  { id: 'f-cse', full_name: 'CSE Faculty' },
  { id: 'f-me', full_name: 'Mechanical Faculty' },
  { id: 'f-both', full_name: 'Shared Faculty' },
  { id: 'f-none', full_name: 'Unassigned Faculty' },
]
const eligibility = [
  { faculty_id: 'f-cse', branch_id: 'cse' },
  { faculty_id: 'f-me', branch_id: 'me' },
  { faculty_id: 'f-both', branch_id: 'cse' },
  { faculty_id: 'f-both', branch_id: 'me' },
]

test('CSE-eligible faculty appear under CSE only', () => {
  const groups = getFacultyBranchGroups(faculty, eligibility, 'cse')
  assert.deepEqual(groups.eligible.map(({ id }) => id), ['f-cse', 'f-both'])
  assert.ok(!groups.eligible.some(({ id }) => id === 'f-me'))
})

test('Mechanical-eligible faculty appear under Mechanical only', () => {
  const groups = getFacultyBranchGroups(faculty, eligibility, 'me')
  assert.deepEqual(groups.eligible.map(({ id }) => id), ['f-me', 'f-both'])
  assert.ok(!groups.eligible.some(({ id }) => id === 'f-cse'))
})

test('one central faculty member can be eligible for multiple branches', () => {
  assert.deepEqual(getFacultyBranchGroups(faculty, eligibility, 'cse').eligible.filter(({ id }) => id === 'f-both').length, 1)
  assert.deepEqual(getFacultyBranchGroups(faculty, eligibility, 'me').eligible.filter(({ id }) => id === 'f-both').length, 1)
})

test('adding eligibility for one branch preserves all other branch eligibility', () => {
  const next = addFacultyBranchLocally(eligibility, 'f-me', 'cse')
  assert.ok(next.some((row) => row.faculty_id === 'f-me' && row.branch_id === 'cse'))
  assert.ok(next.some((row) => row.faculty_id === 'f-me' && row.branch_id === 'me'))
})

test('removing one branch eligibility preserves eligibility in other branches', () => {
  const next = removeFacultyBranchLocally(eligibility, 'f-both', 'cse')
  assert.ok(!next.some((row) => row.faculty_id === 'f-both' && row.branch_id === 'cse'))
  assert.ok(next.some((row) => row.faculty_id === 'f-both' && row.branch_id === 'me'))
})

test('saving branch subject assignments leaves mappings in other branches untouched', () => {
  const subjects = [
    { id: 'cse-1', branch_id: 'cse', activity_type: 'normal' },
    { id: 'cse-2', branch_id: 'cse', activity_type: 'normal' },
    { id: 'me-1', branch_id: 'me', activity_type: 'normal' },
  ]
  const existing = [
    { id: 'map-cse-1', subject_id: 'cse-1' },
    { id: 'map-cse-2', subject_id: 'cse-2' },
    { id: 'map-me-1', subject_id: 'me-1' },
  ]
  const plan = planBranchSubjectAssignments(existing, subjects, ['cse-1'], 'cse')
  assert.deepEqual(plan.removeIds, ['map-cse-2'])
  assert.deepEqual(plan.addIds, [])
  assert.ok(!plan.removeIds.includes('map-me-1'))
})

test('ineligible faculty cannot be assigned a branch subject', () => {
  assert.throws(() => assertFacultyBranchEligibility(null, 'f-me', 'cse'), /not eligible/)
  assert.throws(() => planBranchSubjectAssignments([], [
    { id: 'me-1', branch_id: 'me', activity_type: 'normal' },
  ], ['me-1'], 'cse'), /must belong to the selected branch/)
})

test('faculty with no branch eligibility are explicitly identified', () => {
  const groups = getFacultyBranchGroups(faculty, eligibility, 'cse')
  assert.deepEqual(groups.unassigned.map(({ id }) => id), ['f-none'])
})

test('branch switch reset clears faculty selections, forms, and messages', () => {
  const reset = resetFacultyBranchView()
  assert.equal(reset.selectedFacultyId, null)
  assert.equal(reset.editingId, null)
  assert.equal(reset.formOpen, false)
  assert.equal(reset.message, null)
  assert.deepEqual(reset.selectedSubjectIds, [])
  assert.deepEqual(reset.availabilityDraft, {})
})

test('faculty availability values persist the global day and period coordinates', () => {
  const values = facultyAvailabilityValues('f-cse', { day_of_week: 2, period_number: 3, start_time: '11:00', end_time: '12:00' }, true)
  assert.deepEqual(values, { faculty_id: 'f-cse', day_of_week: 2, period_number: 3, is_available: true })
  assert.ok(!Object.hasOwn(values, 'branch_id'))
})

test('branch assignment planning rejects an ineligible faculty subject branch', () => {
  assert.throws(() => planBranchSubjectAssignments([], [
    { id: 'subject-me', branch_id: 'me', activity_type: 'normal' },
  ], ['subject-me'], 'cse'), /must belong to the selected branch/)
})
