import assert from 'node:assert/strict'
import test from 'node:test'
import { initialBranchId, nextBranchId } from './branchSelection.js'

const branches = [
  { id: 'cse-id', code: 'CSE', name: 'Computer Science' },
  { id: 'mech-id', code: 'ME', name: 'Mechanical' },
]

test('selects the first available branch when no branch is stored', () => {
  assert.equal(initialBranchId(branches, null), 'cse-id')
})

test('restores a previously selected branch that still exists', () => {
  assert.equal(initialBranchId(branches, 'mech-id'), 'mech-id')
})

test('falls back to the first branch when the stored branch is invalid', () => {
  assert.equal(initialBranchId(branches, 'deleted-id'), 'cse-id')
})

test('switches to a requested available branch and rejects an unknown branch', () => {
  assert.equal(nextBranchId(branches, 'cse-id', 'mech-id'), 'mech-id')
  assert.equal(nextBranchId(branches, 'mech-id', 'deleted-id'), 'mech-id')
})

test('handles an empty branch list without selecting a branch', () => {
  assert.equal(initialBranchId([], 'cse-id'), null)
  assert.equal(nextBranchId([], 'cse-id', 'mech-id'), null)
})
