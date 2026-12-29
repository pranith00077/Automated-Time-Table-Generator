import assert from 'node:assert/strict'
import test from 'node:test'

process.env.VITE_SUPABASE_URL ??= 'http://127.0.0.1:54321'
process.env.VITE_SUPABASE_PUBLISHABLE_KEY ??= 'test-publishable-key'
const { deleteFaculty } = await import('./faculty.js')

const FACULTY_ID = 'faculty-row'

class Query {
  constructor(client, table) {
    this.client = client
    this.table = table
    this.operation = 'select'
    this.filters = []
    this.payload = null
    this.maximum = null
  }

  select() { this.operation = 'select'; return this }
  delete() { this.operation = 'delete'; return this }
  update(payload) { this.operation = 'update'; this.payload = payload; return this }
  eq(column, value) { this.filters.push([column, value]); return this }
  limit(value) { this.maximum = value; return this }
  then(resolve, reject) { return Promise.resolve(this.client.execute(this)).then(resolve, reject) }
}

class Client {
  constructor({ feedbackChecks = [], deleteErrors = [] } = {}) {
    this.feedbackChecks = [...feedbackChecks]
    this.deleteErrors = [...deleteErrors]
    this.events = []
  }

  from(table) { return new Query(this, table) }

  execute(query) {
    if (query.table === 'timetable_candidate_feedback' && query.operation === 'select') {
      const next = this.feedbackChecks.shift() ?? []
      if (next.error) return { data: null, error: next.error }
      return { data: next }
    }
    if (query.table === 'faculty' && query.operation === 'delete') {
      this.events.push({ table: query.table, operation: query.operation })
      return { error: this.deleteErrors.shift() ?? null }
    }
    this.events.push({ table: query.table, operation: query.operation, payload: query.payload })
    return { error: null }
  }
}

test('faculty with historical feedback is deactivated without removing assignments or availability', async () => {
  const client = new Client({ feedbackChecks: [[{ id: 'feedback-1' }]] })
  const result = await deleteFaculty(FACULTY_ID, client)

  assert.deepEqual(result, { deactivated: true })
  assert.deepEqual(client.events, [{ table: 'faculty', operation: 'update', payload: { is_active: false } }])
})

test('a feedback row appearing during delete retry causes deactivation before cleanup', async () => {
  const client = new Client({
    feedbackChecks: [[], [{ id: 'feedback-race' }]],
    deleteErrors: [{ code: '23503', message: 'restricted by feedback history' }],
  })
  const result = await deleteFaculty(FACULTY_ID, client)

  assert.deepEqual(result, { deactivated: true })
  assert.deepEqual(client.events.map(({ table, operation }) => [table, operation]), [
    ['faculty', 'delete'],
    ['faculty', 'update'],
  ])
})

test('faculty without feedback keeps the existing hard-delete cleanup path', async () => {
  const client = new Client({ feedbackChecks: [[]] })
  const result = await deleteFaculty(FACULTY_ID, client)

  assert.deepEqual(result, { deactivated: false })
  assert.deepEqual(client.events.map(({ table, operation }) => [table, operation]), [
    ['faculty', 'delete'],
    ['faculty_subjects', 'delete'],
    ['faculty_availability', 'delete'],
  ])
})

test('feedback lookup errors other than a missing table stop deletion safely', async () => {
  const client = new Client({ feedbackChecks: [{ error: { code: '42501', message: 'not authorized' } }] })
  await assert.rejects(deleteFaculty(FACULTY_ID, client), /feedback history could not be checked/)
  assert.deepEqual(client.events, [])
})
