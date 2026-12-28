import test from 'node:test'
import assert from 'node:assert/strict'
import { branchRequestIsCurrent, sectionsForBranch } from '../src/utils/timetableBranchScope.js'

test('timetable section options contain only the selected branch', () => {
  const sections = [
    { id: 'cse-a', branch_id: 'cse' },
    { id: 'me-a', branch_id: 'me' },
    { id: 'cse-b', branch_id: 'cse' },
  ]
  assert.deepEqual(sectionsForBranch(sections, 'cse').map((row) => row.id), ['cse-a', 'cse-b'])
  assert.deepEqual(sectionsForBranch(sections, 'me').map((row) => row.id), ['me-a'])
  assert.deepEqual(sectionsForBranch(sections, null), [])
})

test('a stale request cannot update a different branch or older request', () => {
  assert.equal(branchRequestIsCurrent(4, 4, 'cse', 'cse'), true)
  assert.equal(branchRequestIsCurrent(3, 4, 'cse', 'cse'), false)
  assert.equal(branchRequestIsCurrent(4, 4, 'cse', 'me'), false)
})
