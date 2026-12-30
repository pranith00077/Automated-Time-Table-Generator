import assert from 'node:assert/strict'
import test from 'node:test'

process.env.VITE_SUPABASE_URL ??= 'http://localhost:54321'
process.env.VITE_SUPABASE_PUBLISHABLE_KEY ??= 'test-key'

const { deleteCustomSectionActivity, saveCustomSectionActivity } = await import('../src/services/faculty.js')

test('custom deletion targets every row in the identified section activity group', async () => {
  const calls = []
  const client = {
    async rpc(name, values) {
      calls.push([name, values])
      return { data: 3, error: null }
    },
  }

  await deleteCustomSectionActivity('custom-activity', 'section-1', client)

  assert.deepEqual(calls, [[
    'delete_custom_section_activity',
    { p_custom_activity_id: 'custom-activity', p_section_id: 'section-1' },
  ]])
})

test('custom deletion reports a missing or already removed group', async () => {
  const client = {
    async rpc() {
      return { data: 0, error: null }
    },
  }

  await assert.rejects(deleteCustomSectionActivity('custom-activity', 'section-1', client), /not found or has already been removed/)
})

test('custom deletion uses the admin RPC rather than direct table access', async () => {
  let usedTable = false
  const client = {
    from() { usedTable = true },
    async rpc() { return { data: 1, error: null } },
  }

  await deleteCustomSectionActivity('custom-activity', 'section-1', client)

  assert.equal(usedTable, false)
})

test('custom deletion rejects missing group identity before issuing a delete', async () => {
  let called = false
  await assert.rejects(deleteCustomSectionActivity('', 'section-1', {
    from() { called = true },
  }), /could not be identified/)
  assert.equal(called, false)
})

test('custom editing is delegated to the atomic RPC with its group ID', async () => {
  const calls = []
  const client = {
    async rpc(name, values) {
      calls.push([name, values])
      return { data: 'custom-activity', error: null }
    },
  }

  await saveCustomSectionActivity({
    section_id: 'section-1', day_of_week: 1, activity_name: 'Workshop',
    start_time: '09:00', end_time: '11:00', custom_activity_id: 'custom-activity',
  }, 'branch-1', client)

  assert.equal(calls[0][0], 'save_custom_section_activity')
  assert.equal(calls[0][1].p_custom_activity_id, 'custom-activity')
})
