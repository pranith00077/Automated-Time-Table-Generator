import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizeFacultyPhone } from './facultyPhone.js'

test('normalizes an empty optional faculty phone value to null', () => {
  assert.equal(normalizeFacultyPhone(''), null)
  assert.equal(normalizeFacultyPhone(null), null)
})

test('accepts international phone formats while preserving their display form', () => {
  assert.equal(normalizeFacultyPhone(' +91 (98765) 43210 '), '+91 (98765) 43210')
  assert.equal(normalizeFacultyPhone('9876543210'), '9876543210')
})

test('rejects invalid characters and phone numbers outside the 7 to 15 digit range', () => {
  assert.throws(() => normalizeFacultyPhone('123-abc-7890'), /digits/)
  assert.throws(() => normalizeFacultyPhone('123456'), /7 and 15 digits/)
  assert.throws(() => normalizeFacultyPhone('1234567890123456'), /7 and 15 digits/)
})
