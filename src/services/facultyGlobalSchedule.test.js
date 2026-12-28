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
