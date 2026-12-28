import test from 'node:test'
import assert from 'node:assert/strict'
import {
  notifyTimetableInputsChanged,
  subscribeToTimetableInputChanges,
} from '../src/services/timetablePreviewInvalidation.js'

test('invalidates the current tab and broadcasts an input change to other tabs', () => {
  const originalWindow = globalThis.window
  const target = new EventTarget()
  const storedValues = new Map()
  target.localStorage = {
    setItem(key, value) { storedValues.set(key, value) },
  }
  globalThis.window = target

  try {
    let calls = 0
    const unsubscribe = subscribeToTimetableInputChanges(() => { calls += 1 })
    notifyTimetableInputsChanged()
    assert.equal(calls, 1)
    assert.equal(storedValues.has('timetable-inputs-updated'), true)

    const crossTabEvent = new Event('storage')
    Object.defineProperty(crossTabEvent, 'key', { value: 'timetable-inputs-updated' })
    target.dispatchEvent(crossTabEvent)
    assert.equal(calls, 2)
    unsubscribe()
  } finally {
    if (originalWindow === undefined) delete globalThis.window
    else globalThis.window = originalWindow
  }
})
