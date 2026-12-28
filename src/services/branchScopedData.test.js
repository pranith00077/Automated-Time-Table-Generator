import assert from 'node:assert/strict'
import test from 'node:test'
import {
  assertRecordInBranch,
  createRequestGate,
  deleteBranchRecord,
  filterRowsByBranch,
  resetBranchDraft,
  updateBranchRecord,
  valuesForSelectedBranch,
} from './branchScopedData.js'

function fakeClient(record = null) {
  const mutations = []
  return {
    mutations,
    from(table) {
      let action = 'select'
      let payload
      const filters = {}
      let selection = null
      const query = {
        select(columns) { selection = columns; return this },
        eq(column, value) { filters[column] = value; return this },
        update(values) { action = 'update'; payload = values; return this },
        insert(values) { action = 'insert'; payload = values; return this },
        delete() { action = 'delete'; return this },
        maybeSingle() {
          if (action === 'select') return Promise.resolve({ data: record, error: null })
          const matches = action === 'insert' || Object.entries(filters).every(([key, value]) => String(record?.[key]) === String(value))
          if (matches) mutations.push({ table, action, payload, filters, selection })
          return Promise.resolve({ data: matches ? { id: payload?.id ?? record?.id } : null, error: null })
        },
        then(resolve, reject) {
          if (action !== 'select') mutations.push({ table, action, payload, filters, selection })
          return Promise.resolve({ data: [], error: null }).then(resolve, reject)
        },
      }
      return query
    },
  }
}

test('CSE sections are excluded from Mechanical and Mechanical sections from CSE', () => {
  const sections = [
    { id: 'cse-a', branch_id: 'cse' },
    { id: 'me-a', branch_id: 'me' },
  ]
  assert.deepEqual(filterRowsByBranch(sections, 'me').map(({ id }) => id), ['me-a'])
  assert.deepEqual(filterRowsByBranch(sections, 'cse').map(({ id }) => id), ['cse-a'])
})

test('new sections always use the selected branch', async () => {
  const sectionValues = valuesForSelectedBranch({ branch_id: 'other', section_name: 'A' }, 'cse')
  assert.equal(sectionValues.branch_id, 'cse')
})

test('cross-branch section updates and deletes are rejected', async () => {
  const client = fakeClient({ id: 'section-me', branch_id: 'me' })
  await assert.rejects(updateBranchRecord(client, 'class_sections', 'section-me', 'cse', { section_name: 'B' }, 'class section'), /does not belong to the selected branch/)
  await assert.rejects(deleteBranchRecord(client, 'class_sections', 'section-me', 'cse', 'class section'), /does not belong to the selected branch/)
  assert.equal(client.mutations.length, 0)
})

test('updates and deletes include the selected branch in their database filters', async () => {
  const updateClient = fakeClient({ id: 'section-cse', branch_id: 'cse' })
  await updateBranchRecord(updateClient, 'class_sections', 'section-cse', 'cse', { section_name: 'B' }, 'class section')
  assert.equal(String(updateClient.mutations[0].filters.branch_id), 'cse')

  const deleteClient = fakeClient({ id: 'subject-cse', branch_id: 'cse' })
  await deleteBranchRecord(deleteClient, 'subjects', 'subject-cse', 'cse', 'subject')
  assert.equal(String(deleteClient.mutations[0].filters.branch_id), 'cse')
})

test('new subjects use the selected branch and retain their classroom override', async () => {
  const subjectValues = valuesForSelectedBranch({ branch_id: 'me', classroom_id: 'room-7' }, 'cse')
  assert.equal(subjectValues.branch_id, 'cse')
  assert.equal(subjectValues.classroom_id, 'room-7')
})

test('cross-branch subject updates, status changes, and deletes are rejected', async () => {
  const client = fakeClient({ id: 'subject-me', branch_id: 'me' })
  await assert.rejects(updateBranchRecord(client, 'subjects', 'subject-me', 'cse', { subject_name: 'Changed' }, 'subject'), /does not belong to the selected branch/)
  await assert.rejects(assertRecordInBranch(client, 'subjects', 'subject-me', 'cse', 'subject'), /does not belong to the selected branch/)
  await assert.rejects(deleteBranchRecord(client, 'subjects', 'subject-me', 'cse', 'subject'), /does not belong to the selected branch/)
  assert.equal(client.mutations.length, 0)
})

test('branch switching clears an unsaved form, selected record, visibility, and message', () => {
  assert.deepEqual(resetBranchDraft({ name: 'stale' }), {
    form: { name: 'stale' }, selectedRecordId: null, isOpen: false, message: null,
  })
})

test('a stale branch request cannot overwrite data from the latest request', () => {
  const gate = createRequestGate()
  const cseRequest = gate.begin()
  const mechanicalRequest = gate.begin()
  let visibleBranchData = null
  const commitIfCurrent = (requestId, value) => {
    if (gate.isCurrent(requestId)) visibleBranchData = value
  }

  commitIfCurrent(mechanicalRequest, 'Mechanical sections')
  commitIfCurrent(cseRequest, 'CSE sections from stale response')
  assert.equal(visibleBranchData, 'Mechanical sections')
})
