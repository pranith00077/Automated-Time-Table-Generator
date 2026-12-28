import { supabase } from './supabase.js'
import { assertSectionBelongsToBranch, scopeClassroomAssignmentData } from './classroomBranchLogic.js'

export async function getClassroomAssignmentData(selectedBranchId) {
  const sectionsQuery = supabase.from('class_sections')
    .select('id, academic_year_id, branch_id, year_of_study, semester_number, section_name, student_count, fixed_classroom_id')
    .order('year_of_study').order('semester_number').order('section_name')
  const [yearsResult, branchesResult, sectionsResult, classroomsResult] = await Promise.all([
    supabase.from('academic_years').select('id, name, start_date, is_active').order('start_date', { ascending: false }),
    supabase.from('branches').select('id, code, name').order('code'),
    selectedBranchId ? sectionsQuery.eq('branch_id', selectedBranchId) : Promise.resolve({ data: [], error: null }),
    supabase.from('classrooms').select('id, room_code, room_name, room_type, capacity, is_active').order('room_code'),
  ])

  for (const [label, result] of [['academic years', yearsResult], ['branches', branchesResult], ['class sections', sectionsResult], ['classrooms', classroomsResult]]) {
    if (result.error) throw new Error(`Unable to load ${label}: ${result.error.message}`)
  }
  return scopeClassroomAssignmentData({
    academicYears: yearsResult.data ?? [],
    branches: branchesResult.data ?? [],
    sections: sectionsResult.data ?? [],
    classrooms: classroomsResult.data ?? [],
  }, selectedBranchId)
}

export async function saveFixedClassroomAssignment(sectionId, classroomId, selectedBranchId) {
  if (!sectionId || !classroomId || !selectedBranchId) throw new Error('Select a branch, section, and active classroom before saving.')
  const [roomResult, sectionResult] = await Promise.all([
    supabase.from('classrooms').select('id, room_code, room_type, capacity, is_active').eq('id', classroomId).maybeSingle(),
    supabase.from('class_sections').select('id, branch_id, section_name, student_count').eq('id', sectionId).maybeSingle(),
  ])
  const room = roomResult.data
  const section = sectionResult.data
  if (roomResult.error) throw new Error(roomResult.error.message)
  if (sectionResult.error) throw new Error(sectionResult.error.message)
  assertSectionBelongsToBranch(section, selectedBranchId)
  if (!room || !room.is_active || room.room_type?.toLowerCase() !== 'classroom') {
    throw new Error('Choose an active classroom. Laboratories cannot be fixed theory rooms.')
  }
  if (Number(room.capacity) < Number(section.student_count)) {
    throw new Error(`${room.room_code ?? 'The selected classroom'} cannot seat section ${section.section_name ?? ''} (${section.student_count} students).`)
  }

  const { data, error } = await supabase
    .from('class_sections')
    .update({ fixed_classroom_id: classroomId })
    .eq('id', sectionId)
    .eq('branch_id', selectedBranchId)
    .select('id')
    .maybeSingle()
  if (error) throw new Error(error.message)
  if (!data) throw new Error('The assignment was not saved. Confirm the section is visible and the signed-in administrator has permission to update it.')
}
