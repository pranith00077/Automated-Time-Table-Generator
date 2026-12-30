export function getTimetableSubjectLabel(entry, subjectDetails = null) {
  const detail = entry?.subject_id && subjectDetails?.get
    ? subjectDetails.get(String(entry.subject_id))
    : null
  const abbreviation = String(detail?.abbreviation ?? entry?.abbreviation ?? '').trim()
  return abbreviation || String(entry?.subject_name ?? '').trim() || 'Scheduled class'
}
