export function createSavedTimetableEditDraft(entries) {
  return entries.map((entry, index) => ({ ...entry, _editKey: `entry-${index}` }))
}

export function updateSavedTimetableEditDraft(entries, editKey, changes) {
  return entries.map((entry) => entry._editKey === editKey ? { ...entry, ...changes } : entry)
}

export function discardSavedTimetableEditDraft() {
  return []
}

export function savedTimetableEditPayload(entries) {
  return entries.map((entry) => ({
    section_id: entry.section_id,
    section_activity_assignment_id: entry.section_activity_assignment_id,
    subject_id: entry.subject_id,
    faculty_id: entry.faculty_id,
    classroom_id: entry.classroom_id,
    day_of_week: entry.day_of_week,
    period_number: entry.period_number,
    period_count: entry.period_count,
  }))
}
