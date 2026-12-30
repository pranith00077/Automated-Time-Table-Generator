import assert from 'node:assert/strict'
import test from 'node:test'

process.env.VITE_SUPABASE_URL ??= 'https://example.supabase.co'
process.env.VITE_SUPABASE_PUBLISHABLE_KEY ??= 'test-publishable-key'

const { getFacultyAvailability, saveFacultyAvailability } = await import('./faculty.js')

class AvailabilityClient {
  constructor(rows = []) {
    this.rows = rows
    this.selected = null
    this.upserted = null
  }

  from(table) {
    assert.equal(table, 'faculty_availability')
    return {
      select: (columns) => {
        this.selected = columns
        return {
          eq: async (column, value) => ({
            data: this.rows.filter((row) => row[column] === value),
            error: null,
          }),
        }
      },
      upsert: async (rows, options) => {
        this.upserted = { rows, options }
        return { error: null }
      },
    }
  }
}

test('faculty availability reads and saves the global period-number schema', async () => {
  const client = new AvailabilityClient([
    { id: 'availability-1', faculty_id: 'faculty-1', day_of_week: 1, period_number: 1, is_available: true },
  ])
  const schedule = Array.from({ length: 7 }, (_, index) => ({
    day_of_week: 1,
    period_number: index + 1,
    is_break: false,
    start_time: `${String(9 + index).padStart(2, '0')}:00`,
    end_time: `${String(10 + index).padStart(2, '0')}:00`,
  }))

  const rows = await getFacultyAvailability('faculty-1', client)
  await saveFacultyAvailability('faculty-1', schedule, { '1:1': true, '1:7': true }, client)

  assert.equal(client.selected, 'id, faculty_id, day_of_week, period_number, is_available')
  assert.deepEqual(rows, client.rows)
  assert.equal(client.upserted.options.onConflict, 'faculty_id,day_of_week,period_number')
  assert.equal(client.upserted.rows.length, 7)
  assert.deepEqual(client.upserted.rows.filter((row) => row.is_available).map((row) => row.period_number), [1, 7])
  assert.ok(client.upserted.rows.every((row) => !Object.hasOwn(row, 'start_time') && !Object.hasOwn(row, 'end_time')))
})

function branchSchedule(classCount) {
  return Array.from({ length: 6 }, (_, dayIndex) => Array.from({ length: classCount }, (_, periodIndex) => ({
    day_of_week: dayIndex + 1,
    period_number: periodIndex + 1,
    is_break: false,
    branch_id: classCount === 6 ? 'cse' : 'mechanical',
  }))).flat()
}

test('CSE six-class schedule saves successfully without requiring a seventh class', async () => {
  const client = new AvailabilityClient()
  const schedule = branchSchedule(6)

  await saveFacultyAvailability('assistant-cse', schedule, { '1:1': true, '1:6': true }, client)

  assert.equal(client.upserted.rows.length, 36)
  assert.ok(client.upserted.rows.every((row) => row.faculty_id === 'assistant-cse'))
  assert.equal(client.upserted.rows.some((row) => row.period_number === 7), false)
  assert.deepEqual(client.upserted.rows.filter((row) => row.day_of_week === 1 && row.is_available).map((row) => row.period_number), [1, 6])
})

test('Mechanical seven-class schedule remains supported', async () => {
  const client = new AvailabilityClient()
  const schedule = branchSchedule(7)

  await saveFacultyAvailability('assistant-mech', schedule, { '1:7': true }, client)

  assert.equal(client.upserted.rows.length, 42)
  assert.deepEqual(client.upserted.rows.filter((row) => row.day_of_week === 1 && row.is_available).map((row) => row.period_number), [7])
})

test('unselected configured classes are explicitly saved as unavailable for every configured day', async () => {
  const client = new AvailabilityClient([
    { id: 'old-class', faculty_id: 'faculty-1', day_of_week: 1, period_number: 2, is_available: true },
  ])
  const schedule = branchSchedule(6)
  const selected = { '1:2': true, '3:5': true }

  await saveFacultyAvailability('faculty-1', schedule, selected, client)

  assert.equal(client.upserted.rows.length, 36)
  assert.deepEqual(client.upserted.rows.filter((row) => row.is_available).map((row) => `${row.day_of_week}:${row.period_number}`), ['1:2', '3:5'])
  assert.ok(client.upserted.rows.filter((row) => !row.is_available).length > 0)
  assert.ok(client.upserted.rows.some((row) => row.day_of_week === 1 && row.period_number === 1 && row.is_available === false))
  assert.equal(client.upserted.options.onConflict, 'faculty_id,day_of_week,period_number')
})

test('break slots are never written as faculty availability', async () => {
  const client = new AvailabilityClient()
  const schedule = [...branchSchedule(6), { day_of_week: 1, period_number: null, is_break: true }]

  await saveFacultyAvailability('faculty-1', schedule, {}, client)

  assert.equal(client.upserted.rows.length, 36)
  assert.ok(client.upserted.rows.every((row) => Number.isInteger(row.period_number)))
})
