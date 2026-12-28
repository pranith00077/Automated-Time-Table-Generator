import test from 'node:test'
import assert from 'node:assert/strict'
import { intervalFits, intervalsOverlap } from './intervals.js'

test('faculty interval matching uses clock times instead of period numbers', () => {
  const csePeriodTwo = { day_of_week: 1, period_number: 2, start_time: '10:00', end_time: '11:00' }
  const mechanicalPeriodTwo = { day_of_week: 1, period_number: 2, start_time: '11:00', end_time: '12:00' }
  const availability = { day_of_week: 1, start_time: '10:30', end_time: '11:30' }
  assert.equal(intervalFits(csePeriodTwo, availability), false)
  assert.equal(intervalFits(mechanicalPeriodTwo, availability), false)
  assert.equal(intervalFits({ ...csePeriodTwo, start_time: '10:30' }, availability), true)
})

test('resource conflicts use half-open clock intervals across branches', () => {
  const cse = { day_of_week: 1, start_time: '10:00', end_time: '11:00' }
  assert.equal(intervalsOverlap(cse, { day_of_week: 1, start_time: '10:45', end_time: '11:30' }), true)
  assert.equal(intervalsOverlap(cse, { day_of_week: 1, start_time: '11:00', end_time: '12:00' }), false)
  assert.equal(intervalsOverlap(cse, { day_of_week: 2, start_time: '10:15', end_time: '10:45' }), false)
})
