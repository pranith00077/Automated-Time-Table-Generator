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
  then(resolve, reject) { return Promise.resolve(this.execute()).then(resolve, reject) }
  execute() {
    let data = (this.client.tables[this.table] ?? []).filter((row) => this.filters.every(([column, value]) => row[column] === value))
    for (const column of [...this.orders].reverse()) data = [...data].sort((left, right) => String(left[column] ?? '').localeCompare(String(right[column] ?? '')))
    return { data, error: null }
  }
}

class BranchScheduleClient {
  constructor(timeSlots = []) {
    this.tables = {
      academic_years: [],
      branches: [{ id: 'cse', code: '05', name: 'CSE' }, { id: 'me', code: 'ME', name: 'Mechanical' }],
      class_sections: [{ id: 'cse-section', branch_id: 'cse' }, { id: 'me-section', branch_id: 'me' }],
      time_slots: timeSlots,
    }
    this.queryLog = []
    this.rpcCalls = []
  }
  from(table) { return new Query(this, table) }
  async rpc(name, payload) {
    this.rpcCalls.push({ name, payload })
    const branchId = payload.p_branch_id
    const submittedDays = [...new Set(payload.p_day_periods.map((slot) => Number(slot.day_of_week)))]
    this.tables.time_slots = this.tables.time_slots.filter((slot) => slot.branch_id !== branchId || !submittedDays.includes(Number(slot.day_of_week)) || slot.is_demo === true)
    this.tables.time_slots.push(...payload.p_day_periods.map((slot, index) => ({ id: `saved-${branchId}-${index}`, branch_id: branchId, ...slot, is_demo: false })))
    return { error: null }
  }
}

function daySchedule(day, teachingCount, { breakAt = null } = {}) {
  const rows = []
  let period = 0
  const count = teachingCount + (breakAt ? 1 : 0)
  for (let slotOrder = 1; slotOrder <= count; slotOrder += 1) {
    const isBreak = slotOrder === breakAt
    if (!isBreak) period += 1
    const start = 8 * 60 + (slotOrder - 1) * 65
    const end = start + (isBreak ? 5 : 60)
    rows.push({
      day_of_week: day, slot_order: slotOrder, period_number: isBreak ? null : period,
      start_time: `${String(Math.floor(start / 60)).padStart(2, '0')}:${String(start % 60).padStart(2, '0')}`,
      end_time: `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`,
      is_break: isBreak, is_enabled: true,
    })
  }
  return rows
}

test('Academic Setup loads the selected branch schedule when switching between CSE six and MECH seven periods', async () => {
  const slots = [...daySchedule(1, 6), ...daySchedule(1, 7).map((slot) => ({ ...slot, day_of_week: 2 }))]
    .map((slot, index) => ({ id: `slot-${index}`, branch_id: index < 6 ? 'cse' : 'me', ...slot, is_demo: false }))
  const client = new BranchScheduleClient(slots)
  const cse = await getAcademicSetupData('cse', client)
  const me = await getAcademicSetupData('me', client)
  assert.equal(cse.timeSlots.filter((slot) => slot.day_of_week === 1 && !slot.is_break).length, 6)
  assert.equal(me.timeSlots.filter((slot) => slot.day_of_week === 2 && !slot.is_break).length, 7)
  assert.ok(client.queryLog.filter((query) => query.table === 'time_slots').every((query) => query.filters.some(([column, value]) => column === 'branch_id' && ['cse', 'me'].includes(value))))
})

test('saving CSE schedule does not change the MECH schedule and sends branch identity to the RPC', async () => {
  const cseSlots = daySchedule(1, 6).map((slot, index) => ({ id: `c-${index}`, branch_id: 'cse', ...slot, is_demo: false }))
  const mechSlots = daySchedule(1, 7).map((slot, index) => ({ id: `m-${index}`, branch_id: 'me', ...slot, is_demo: false }))
  const client = new BranchScheduleClient([...cseSlots, ...mechSlots])
  const mechBefore = structuredClone(mechSlots)
  await saveTimeSlots('cse', [1], daySchedule(1, 6, { breakAt: 4 }), client)
  assert.equal(client.rpcCalls[0].payload.p_branch_id, 'cse')
  assert.deepEqual(client.tables.time_slots.filter((slot) => slot.branch_id === 'me'), mechBefore)
  assert.equal(client.tables.time_slots.filter((slot) => slot.branch_id === 'cse' && !slot.is_break).length, 6)
  assert.equal(client.tables.time_slots.filter((slot) => slot.branch_id === 'cse' && slot.is_break).length, 1)
})

test('schedule validation counts teaching periods and excludes breaks', async () => {
  const client = new BranchScheduleClient()
  await assert.rejects(saveTimeSlots('cse', [1], daySchedule(1, 0), client), /between one and twelve/i)
  await saveTimeSlots('me', [1], daySchedule(1, 7, { breakAt: 4 }), client)
  assert.equal(client.tables.time_slots.filter((slot) => slot.branch_id === 'me' && !slot.is_break).length, 7)
})
