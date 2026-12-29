export const TIMETABLE_FEEDBACK_CATEGORIES = [
  { key: 'section_distribution', label: 'Section daily distribution', options: ['balanced', 'uneven', 'not reviewed'] },
  { key: 'faculty_workload', label: 'Faculty workload balance', options: ['balanced', 'uneven', 'not reviewed'] },
  { key: 'schedule_gaps', label: 'Schedule gaps', options: ['few', 'some', 'many', 'not reviewed'] },
  { key: 'room_suitability', label: 'Room suitability', options: ['suitable', 'mixed', 'unsuitable', 'not reviewed'] },
]

export function getTimetableFeedbackKey(generation) {
  if (!generation?.generation_group_id || !generation?.candidate_signature) return null
  return `${generation.generation_group_id}:${generation.candidate_signature}`
}

export function canSubmitAdministratorFeedback(generation, isAuthenticated, isSubmitting, submittedKey) {
  const candidateKey = getTimetableFeedbackKey(generation)
  return Boolean(
    isAuthenticated
    && candidateKey
    && ['OPTIMAL', 'FEASIBLE'].includes(generation.status)
    && !isSubmitting
    && submittedKey !== candidateKey,
  )
}

export function createTimetableFeedbackPayload(generation, { rating, categories, comments }) {
  const candidateKey = getTimetableFeedbackKey(generation)
  if (!candidateKey) throw new Error('This preview does not include a feedback candidate reference.')
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new Error('Choose a rating from 1 to 5.')
  const selectedCategories = Object.fromEntries(
    Object.entries(categories ?? {}).filter(([, value]) => typeof value === 'string' && value.length > 0),
  )
  return {
    generation_group_id: generation.generation_group_id,
    candidate_signature: generation.candidate_signature,
    rating,
    categories: selectedCategories,
    comments: String(comments ?? '').trim() || null,
  }
}

export function getTimetableFeedbackErrorMessage(error) {
  if (error?.status === 409) return 'Feedback was already submitted for this candidate.'
  return error?.message || 'Feedback could not be submitted. Please try again.'
}
