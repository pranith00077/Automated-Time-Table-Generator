import assert from 'node:assert/strict'
import test from 'node:test'
import { from12HourParts, minutesFrom24HourTime, to12HourParts } from './timeFormat.js'

test('converts saved database times into padded 12-hour fields', () => {
  assert.deepEqual(to12HourParts('00:00:00'), { hour: '12', minute: '00', meridiem: 'AM' })
  assert.deepEqual(to12HourParts('09:30'), { hour: '09', minute: '30', meridiem: 'AM' })
  assert.deepEqual(to12HourParts('12:45:00'), { hour: '12', minute: '45', meridiem: 'PM' })
  assert.deepEqual(to12HourParts('13:45'), { hour: '01', minute: '45', meridiem: 'PM' })
  assert.deepEqual(to12HourParts('21:00'), { hour: '09', minute: '00', meridiem: 'PM' })
})

test('converts independently selected 12-hour parts to database time values', () => {
  assert.equal(from12HourParts({ hour: '12', minute: '00', meridiem: 'AM' }), '00:00')
  assert.equal(from12HourParts({ hour: '12', minute: '45', meridiem: 'PM' }), '12:45')
  assert.equal(from12HourParts({ hour: '01', minute: '45', meridiem: 'PM' }), '13:45')
  assert.equal(from12HourParts({ hour: '09', minute: '00', meridiem: 'PM' }), '21:00')
  assert.equal(from12HourParts({ hour: '', minute: '30', meridiem: 'AM' }), null)
  assert.equal(from12HourParts({ hour: '13', minute: '30', meridiem: 'AM' }), null)
})

test('validates stored 24-hour time values', () => {
  assert.equal(minutesFrom24HourTime('21:00'), 1260)
  assert.equal(minutesFrom24HourTime('24:00'), null)
  assert.equal(minutesFrom24HourTime('12:60'), null)
  assert.equal(minutesFrom24HourTime('9:00'), null)
})
