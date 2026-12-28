import assert from 'node:assert/strict'
import test from 'node:test'

process.env.VITE_SUPABASE_URL ??= 'https://example.supabase.co'
process.env.VITE_SUPABASE_PUBLISHABLE_KEY ??= 'test-publishable-key'

const { getAcademicSetupData, saveTimeSlots } = await import('./academicSetup.js')

class Query {
  constructor(client, table) {
    this.client = client
    this.table = table
    this.filters = []
    this.orders = []
    this.queryLog = { table, filters: this.filters, columns: null }
    client.queryLog.push(this.queryLog)
  }

  select(columns) { this.queryLog.columns = columns; return this }
  eq(column, value) { this.filters.push([column, value]); return this }
  order(column) { this.orders.push(column); return this }

  then(resolve, reject) {
    return Promise.resolve(this.execute()).then(resolve, reject)
  }

  execute() {
    let data = (this.client.tables[this.table] ?? []).filter((row) => this.filters.every(([column, value]) => row[column] === value))
    for (const column of [...this.orders].reverse()) data = [...data].sort((left, right) => String(left[column] ?? '').localeCompare(String(right[column] ?? '')))
    return { data, error: null }
  }
}

class GlobalScheduleClient {
  constructor(timeSlots = []) {
    this.tables = {
      academic_years: [],
      branches: [
        { id: 'cse', code: '05', name: 'CSE' },
        { id: 'me', code: '01', name: 'Mechanical' },
      ],
      class_sections: [
        { id: 'cse-section', branch_id: 'cse', section_name: 'CSE A' },
        { id: 'me-section', branch_id: 'me', section_name: 'ME A' },
      ],
      time_slots: timeSlots,
    }
    this.queryLog = []
    this.rpcCalls = []
  }

  from(table) { return new Query(this, table) }

  async rpc(name, payload) {
    this.rpcCalls.push({ name, payload })
    const submittedDays = [...new Set(payload.p_day_periods.map((slot) => Number(slot.day_of_week)))]
    this.tables.time_slots = this.tables.time_slots.filter((slot) => !submittedDays.includes(Number(slot.day_of_week)) || slot.is_demo === true)
    this.tables.time_slots.push(...payload.p_day_periods.map((slot, index) => ({
      id: `saved-${submittedDays.join('-')}-${index}`,
      ...slot,
      is_demo: false,
    })))
    return { error: null }
  }
}

function sevenPeriodDay(day, { withBreak = false } = {}) {
  const rows = []
  let period = 0
  const blockCount = withBreak ? 8 : 7
  for (let slotOrder = 1; slotOrder <= blockCount; slotOrder += 1) {
    const isBreak = withBreak && slotOrder === 4
    const start = 9 * 60 + (slotOrder - 1) * 60
    const end = start + (isBreak ? 15 : 60)
    if (!isBreak) period += 1
    rows.push({
      day_of_week: day,
      slot_order: slotOrder,
      period_number: isBreak ? null : period,
      start_time: `${String(Math.floor(start / 60)).padStart(2, '0')}:${String(start % 60).padStart(2, '0')}`,
      end_time: `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`,
      is_break: isBreak,
      is_enabled: true,
    })
  }
  return rows
}

test('Academic Setup loads one global seven-period schedule for CSE and Mechanical without a slot branch column', async () => {
  const globalSlots = [...sevenPeriodDay(1), ...sevenPeriodDay(2)]
    .map((slot, index) => ({ id: `slot-${index}`, ...slot, is_demo: false }))
  const client = new GlobalScheduleClient(globalSlots)

  const cse = await getAcademicSetupData('cse', client)
  const mechanical = await getAcademicSetupData('me', client)

  assert.deepEqual(cse.classSections.map((section) => section.id), ['cse-section'])
  assert.deepEqual(mechanical.classSections.map((section) => section.id), ['me-section'])
  assert.deepEqual(cse.timeSlots, mechanical.timeSlots)
  assert.equal(cse.timeSlots.filter((slot) => slot.day_of_week === 1 && !slot.is_break).length, 7)
  assert.equal(mechanical.timeSlots.filter((slot) => slot.day_of_week === 1 && !slot.is_break).length, 7)
  const scheduleQueries = client.queryLog.filter((query) => query.table === 'time_slots')
  assert.equal(scheduleQueries.length, 2)
  assert.ok(scheduleQueries.every((query) => query.filters.every(([column]) => column === 'is_demo')))
  assert.ok(scheduleQueries.every((query) => !query.columns.includes('branch_id')))
})

test('Academic Setup saves through the existing global RPC and leaves unselected days untouched', async () => {
  const unselectedSaturday = sevenPeriodDay(6).map((slot, index) => ({ id: `saturday-${index}`, ...slot, is_demo: false }))
  const client = new GlobalScheduleClient(unselectedSaturday)
  const submitted = [...sevenPeriodDay(1, { withBreak: true }), ...sevenPeriodDay(2)]

  await saveTimeSlots([1, 2], submitted, client)

  assert.equal(client.rpcCalls.length, 1)
  assert.equal(client.rpcCalls[0].name, 'save_day_specific_time_slots')
  assert.equal(Object.hasOwn(client.rpcCalls[0].payload, 'p_branch_id'), false)
  assert.equal(client.tables.time_slots.filter((slot) => slot.day_of_week === 1 && !slot.is_break).length, 7)
  assert.equal(client.tables.time_slots.filter((slot) => slot.day_of_week === 1 && slot.is_break).length, 1)
  assert.equal(client.tables.time_slots.filter((slot) => slot.day_of_week === 6).length, 7)
})

test('Academic Setup rejects a global day with fewer than seven teaching periods', async () => {
  const client = new GlobalScheduleClient()
  await assert.rejects(saveTimeSlots([1], sevenPeriodDay(1).slice(0, 6), client), /exactly seven teaching periods/i)
  assert.equal(client.rpcCalls.length, 0)
})
