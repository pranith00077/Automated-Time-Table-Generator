import { filterRowsByBranch } from './branchScopedData.js'

export function scopeClassroomAssignmentData(data, selectedBranchId) {
  return {
    ...data,
    sections: filterRowsByBranch(data?.sections, selectedBranchId),
    classrooms: data?.classrooms ?? [],
  }
}

export function assertSectionBelongsToBranch(section, selectedBranchId, label = 'class section') {
  if (!selectedBranchId) throw new Error(`Select a branch before changing a ${label}.`)
  if (!section || String(section.branch_id) !== String(selectedBranchId)) {
    throw new Error(`This ${label} does not belong to the selected branch. No changes were made.`)
  }
}

export function scopeFixedActivities(assignments, sections, selectedBranchId) {
  const sectionById = new Map((sections ?? []).map((section) => [String(section.id), section]))
  return (assignments ?? []).filter((assignment) => (
    String(sectionById.get(String(assignment.section_id))?.branch_id) === String(selectedBranchId)
  ))
}

export function validateSubjectOverrideCapacity(subject, sections, room) {
  const matchingSections = (sections ?? []).filter((section) => (
    String(section.branch_id) === String(subject.branch_id)
    && Number(section.year_of_study) === Number(subject.year_of_study)
    && Number(section.semester_number) === Number(subject.semester_number)
  ))
  const tooSmall = matchingSections.find((section) => Number(room.capacity) < Number(section.student_count))
  if (tooSmall) {
    throw new Error(`${room.room_code} seats ${room.capacity}, but section ${tooSmall.section_name} has ${tooSmall.student_count} students.`)
  }
}

export function resetAssignmentView() {
  return {
    sections: [],
    sectionDrafts: {},
    search: '',
    yearFilter: 'all',
    statusFilter: 'all',
    message: null,
    savingSectionId: null,
  }
}
