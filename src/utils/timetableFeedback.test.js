import assert from 'node:assert/strict'
import test from 'node:test'
import {
  canSubmitAdministratorFeedback,
  createTimetableFeedbackPayload,
  getTimetableFeedbackErrorMessage,
  getTimetableFeedbackKey,
} from './timetableFeedback.js'

const generation = {
  status: 'OPTIMAL',
  generation_group_id: 'group-from-backend',
  candidate_signature: 'a'.repeat(64),
}

test('feedback payload reuses the backend candidate reference and excludes reviewer identity', () => {
  const payload = createTimetableFeedbackPayload(generation, {
    rating: 5,
    categories: { section_distribution: 'balanced', schedule_gaps: '' },
    comments: '  Looks good  ',
  })

  assert.deepEqual(payload, {
    generation_group_id: generation.generation_group_id,
    candidate_signature: generation.candidate_signature,
    rating: 5,
    categories: { section_distribution: 'balanced' },
    comments: 'Looks good',
  })
  assert.equal('reviewer_auth_user_id' in payload, false)
  assert.equal('reviewer_type' in payload, false)
})

test('feedback requires the generation response candidate reference and a 1 to 5 rating', () => {
  assert.throws(() => createTimetableFeedbackPayload({ ...generation, candidate_signature: null }, { rating: 3 }))
  assert.throws(() => createTimetableFeedbackPayload(generation, { rating: 6 }))
})

test('only an authenticated administrator with a valid candidate can submit once', () => {
  const key = getTimetableFeedbackKey(generation)
  assert.equal(canSubmitAdministratorFeedback(generation, true, false, null), true)
  assert.equal(canSubmitAdministratorFeedback(generation, false, false, null), false)
  assert.equal(canSubmitAdministratorFeedback({ ...generation, status: 'INFEASIBLE' }, true, false, null), false)
  assert.equal(canSubmitAdministratorFeedback(generation, true, true, null), false)
  assert.equal(canSubmitAdministratorFeedback(generation, true, false, key), false)
})

test('HTTP 409 is shown as an already-submitted state', () => {
  assert.equal(
    getTimetableFeedbackErrorMessage({ status: 409, message: 'duplicate' }),
    'Feedback was already submitted for this candidate.',
  )
})
