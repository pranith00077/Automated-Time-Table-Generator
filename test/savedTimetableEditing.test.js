import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createSavedTimetableEditDraft,
  discardSavedTimetableEditDraft,
  savedTimetableEditPayload,
  updateSavedTimetableEditDraft,
} from '../src/utils/savedTimetableEditing.js'

const savedEntry = {
  section_id: 'section-id',
  subject_id: 'subject-id',
  faculty_id: 'faculty-id',
  classroom_id: 'room-id',
  day_of_week: 1,
  period_number: 2,
  period_count: 2,
  subject_name: 'Original subject',
}

test('loads saved entries into a separate editable draft and serializes editable fields', () => {
  const draft = createSavedTimetableEditDraft([savedEntry])
  const changed = updateSavedTimetableEditDraft(draft, 'entry-0', {
    subject_id: 'new-subject',
    faculty_id: 'new-faculty',
    classroom_id: 'new-room',
    day_of_week: 3,
    period_number: 4,
  })

  assert.equal(savedEntry.subject_id, 'subject-id')
  assert.deepEqual(savedTimetableEditPayload(changed), [{
    section_id: 'section-id',
    section_activity_assignment_id: undefined,
    subject_id: 'new-subject',
    faculty_id: 'new-faculty',
    classroom_id: 'new-room',
    day_of_week: 3,
    period_number: 4,
    period_count: 2,
  }])
})

test('cancel discards draft edits without changing the saved entry', () => {
  const draft = createSavedTimetableEditDraft([savedEntry])
  updateSavedTimetableEditDraft(draft, 'entry-0', { day_of_week: 5, period_number: 6 })

  assert.deepEqual(discardSavedTimetableEditDraft(), [])
  assert.equal(savedEntry.day_of_week, 1)
  assert.equal(savedEntry.period_number, 2)
})
