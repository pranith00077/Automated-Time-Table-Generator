import assert from 'node:assert/strict'
import test from 'node:test'
process.env.VITE_SUPABASE_URL ||= 'https://example.supabase.co'
process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||= 'test-publishable-key'
const { getCrcNamesForScopes, saveCrcAssignment } = await import('../src/services/crcAssignments.js')

class Query {
  constructor(rows) { this.rows = rows; this.filters = [] }
  select() { return this }
  in(column, values) { this.filters.push([column, values.map(String)]); return this }
  then(resolve, reject) {
    const rows = this.rows.filter((row) => this.filters.every(([column, values]) => values.includes(String(row[column]))))
    return Promise.resolve({ data: rows, error: null }).then(resolve, reject)
  }
}

function readClient(assignments, faculty) {
  return { from(table) { return new Query(table === 'class_representative_coordinators' ? assignments : faculty) } }
}

test('CRC retrieval matches branch, year, and semester independently and supports one faculty in multiple scopes', async () => {
  const assignments = [
    { branch_id: 'cse', academic_year_id: 'year-1', semester_number: 1, faculty_id: 'f1' },
    { branch_id: 'mech', academic_year_id: 'year-1', semester_number: 1, faculty_id: 'f2' },
    { branch_id: 'cse', academic_year_id: 'year-2', semester_number: 1, faculty_id: 'f3' },
    { branch_id: 'cse', academic_year_id: 'year-1', semester_number: 2, faculty_id: 'f1' },
  ]
  const names = await getCrcNamesForScopes([
    ...assignments.map(({ branch_id, academic_year_id, semester_number }) => ({ branch_id, academic_year_id, semester_number })),
    { branch_id: 'cse', academic_year_id: 'year-missing', semester_number: 2 },
  ], readClient(assignments, [
    { id: 'f1', full_name: 'Same Faculty' }, { id: 'f2', full_name: 'Mechanical CRC' }, { id: 'f3', full_name: 'New Year CRC' },
  ]))
  assert.deepEqual(names, {
    'cse:year-1:1': 'Same Faculty',
    'mech:year-1:1': 'Mechanical CRC',
    'cse:year-2:1': 'New Year CRC',
    'cse:year-1:2': 'Same Faculty',
  })
})

test('CRC assignment uses the authenticated admin RPC for reassignment and removal', async () => {
  const calls = []
  const client = { async rpc(name, args) { calls.push({ name, args }); return { error: null } } }
  const scope = { branch_id: 'branch', academic_year_id: 'year', semester_number: 2 }
  await saveCrcAssignment('faculty', scope, true, client)
  await saveCrcAssignment('faculty', scope, false, client)
  assert.deepEqual(calls, [
    { name: 'set_class_representative_coordinator', args: { p_faculty_id: 'faculty', p_branch_id: 'branch', p_academic_year_id: 'year', p_semester_number: 2, p_set_as_crc: true } },
    { name: 'set_class_representative_coordinator', args: { p_faculty_id: 'faculty', p_branch_id: 'branch', p_academic_year_id: 'year', p_semester_number: 2, p_set_as_crc: false } },
  ])
})

test('CRC assignment rejects incomplete scope before calling Supabase', async () => {
  await assert.rejects(saveCrcAssignment('faculty', { branch_id: 'branch', academic_year_id: '', semester_number: 1 }, true, { rpc() { throw new Error('must not call') } }), /Select a faculty member, branch, academic year, and semester/)
})
