export function getFacultyBranchGroups(faculty, facultyBranches, selectedBranchId) {
  const eligibleIds = new Set((facultyBranches ?? [])
    .filter((row) => String(row.branch_id) === String(selectedBranchId))
    .map((row) => String(row.faculty_id)))
  const assignedIds = new Set((facultyBranches ?? []).map((row) => String(row.faculty_id)))
  return {
    eligible: (faculty ?? []).filter((member) => eligibleIds.has(String(member.id))),
    other: (faculty ?? []).filter((member) => !eligibleIds.has(String(member.id))),
    unassigned: (faculty ?? []).filter((member) => !assignedIds.has(String(member.id))),
  }
}

export function addFacultyBranchLocally(rows, facultyId, branchId) {
  if ((rows ?? []).some((row) => String(row.faculty_id) === String(facultyId) && String(row.branch_id) === String(branchId))) {
    return [...(rows ?? [])]
  }
  return [...(rows ?? []), { faculty_id: facultyId, branch_id: branchId }]
}

export function removeFacultyBranchLocally(rows, facultyId, branchId) {
  return (rows ?? []).filter((row) => (
    String(row.faculty_id) !== String(facultyId) || String(row.branch_id) !== String(branchId)
  ))
}

export function assertFacultyBranchEligibility(eligibility, facultyId, branchId) {
  if (!facultyId || !branchId || !eligibility) {
    throw new Error('This faculty member is not eligible to teach the selected branch.')
  }
}

export function planBranchSubjectAssignments(existingRows, subjects, desiredSubjectIds, branchId) {
  const subjectById = new Map((subjects ?? []).map((subject) => [String(subject.id), subject]))
  const desiredIds = [...new Set((desiredSubjectIds ?? []).map(String))]
  for (const subjectId of desiredIds) {
    const subject = subjectById.get(subjectId)
    if (!subject || String(subject.branch_id) !== String(branchId)) {
      throw new Error('Every assigned subject must belong to the selected branch.')
    }
    if ((subject.activity_type ?? 'normal') !== 'normal') {
      throw new Error('Only normal subjects can be assigned directly to faculty.')
    }
  }

  const branchSubjects = new Map((subjects ?? [])
    .filter((subject) => String(subject.branch_id) === String(branchId))
    .map((subject) => [String(subject.id), subject]))
  const branchRows = (existingRows ?? []).filter((row) => branchSubjects.has(String(row.subject_id)))
  const rowsBySubject = new Map()
  for (const row of branchRows) {
    const subjectId = String(row.subject_id)
    if (rowsBySubject.has(subjectId)) {
      throw new Error('Duplicate subject assignments exist for this faculty member. Resolve duplicates before saving.')
    }
    rowsBySubject.set(subjectId, row)
  }

  const retainedSpecialIds = [...branchSubjects.values()]
    .filter((subject) => ['library', 'no_class', 'seminar'].includes(subject.activity_type)
      || String(subject.subject_type ?? '').toLowerCase() === 'lab')
    .map((subject) => String(subject.id))
  const desired = new Set([...desiredIds, ...retainedSpecialIds])
  return {
    removeIds: branchRows.filter((row) => !desired.has(String(row.subject_id))).map((row) => row.id),
    addIds: desiredIds.filter((subjectId) => !rowsBySubject.has(subjectId)),
  }
}

export function facultyAvailabilityValues(facultyId, slot, isAvailable) {
  return {
    faculty_id: facultyId,
    day_of_week: Number(slot.day_of_week),
    period_number: Number(slot.period_number),
    is_available: Boolean(isAvailable),
  }
}

export function resetFacultyBranchView() {
  return {
    faculty: [],
    otherFaculty: [],
    unassignedFaculty: [],
    facultyBranches: [],
    subjects: [],
    facultySubjects: [],
    selectedFacultyId: null,
    panelMode: null,
    selectedSubjectIds: [],
    availabilityDraft: {},
    eligibilityCandidateId: '',
    form: {
      employee_code: '',
      full_name: '',
      email: '',
      phone: '',
      department: '',
      max_weekly_periods: '20',
      is_active: true,
    },
    formOpen: false,
    editingId: null,
    message: null,
    search: '',
    statusFilter: 'all',
  }
}
