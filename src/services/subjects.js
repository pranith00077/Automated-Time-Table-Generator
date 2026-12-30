import { supabase } from './supabase.js'
import { assertRecordInBranch, deleteBranchRecord, filterRowsByBranch, updateBranchRecord, valuesForSelectedBranch } from './branchScopedData.js'
import { validateSubjectOverrideCapacity } from './classroomBranchLogic.js'
import { generateSubjectAbbreviation } from '../utils/subjectAbbreviation.js'

export async function getSubjectManagementData(selectedBranchId) {
  const subjectsQuery = supabase.from('subjects').select('*').order('subject_code')
  const sectionsQuery = supabase.from('class_sections')
    .select('id, academic_year_id, branch_id, year_of_study, semester_number, section_name, student_count')
    .order('year_of_study').order('semester_number').order('section_name')
  const [subjectsResult, branchesResult, sectionsResult, classroomsResult] = await Promise.all([
    selectedBranchId ? subjectsQuery.eq('branch_id', selectedBranchId) : Promise.resolve({ data: [], error: null }),
    supabase.from('branches').select('id, code, name').order('code'),
    selectedBranchId ? sectionsQuery.eq('branch_id', selectedBranchId) : Promise.resolve({ data: [], error: null }),
    supabase.from('classrooms').select('id, room_code, room_name, room_type, capacity, is_active').order('room_code'),
  ])

  if (subjectsResult.error) throw new Error(subjectsResult.error.message)
  if (branchesResult.error) throw new Error(branchesResult.error.message)
  if (sectionsResult.error) throw new Error(sectionsResult.error.message)
  if (classroomsResult.error) throw new Error(classroomsResult.error.message)

  return {
    subjects: filterRowsByBranch(subjectsResult.data, selectedBranchId),
    branches: branchesResult.data ?? [],
    classSections: filterRowsByBranch(sectionsResult.data, selectedBranchId),
    classrooms: classroomsResult.data ?? [],
  }
}

export async function saveSubject(values, id = null, selectedBranchId, client = supabase) {
  if (!selectedBranchId) throw new Error('Select a branch before saving a subject.')
  if (id) await assertRecordInBranch(client, 'subjects', id, selectedBranchId, 'subject')
  const activityType = String(values.activity_type ?? 'normal').trim().toLowerCase()
  if (!['normal', 'library', 'no_class'].includes(activityType)) {
    throw new Error('Activity type must be Normal Subject, Library, or No Class.')
  }
  const subjectType = String(values.subject_type ?? '').trim().toLowerCase()
  if (subjectType !== 'theory' && subjectType !== 'lab') {
    throw new Error('Subject type must be Theory or Lab.')
  }
  const yearOfStudy = Number(values.year_of_study)
  const semesterNumber = Number(values.semester_number)
  if (!Number.isInteger(yearOfStudy) || yearOfStudy < 1 || !Number.isInteger(semesterNumber) || semesterNumber < 1) {
    throw new Error('Select a valid year of study and semester for this subject.')
  }

  const classroomId = values.classroom_id ? String(values.classroom_id) : null
  if (classroomId) {
    const { data: room, error } = await supabase
      .from('classrooms')
      .select('id, room_code, room_type, capacity, is_active')
      .eq('id', classroomId)
      .maybeSingle()
    if (error) throw new Error(error.message)
    const expectedType = activityType === 'normal' ? (subjectType === 'lab' ? 'lab' : 'classroom') : null
    if (!room || !room.is_active || (expectedType && String(room.room_type).toLowerCase() !== expectedType)) {
      const roomLabel = expectedType === 'lab' ? 'laboratory' : expectedType === 'classroom' ? 'classroom' : 'room'
      throw new Error(`Choose an active ${roomLabel} for this subject, or leave the classroom blank${activityType === 'normal' ? ' to inherit the section default' : ' if no room is required'}.`)
    }
    const { data: matchingSections, error: sectionsError } = await supabase.from('class_sections')
      .select('branch_id, year_of_study, semester_number, section_name, student_count')
      .eq('branch_id', selectedBranchId)
      .eq('year_of_study', yearOfStudy)
      .eq('semester_number', semesterNumber)
    if (sectionsError) throw new Error(sectionsError.message)
    validateSubjectOverrideCapacity({ ...values, branch_id: selectedBranchId, year_of_study: yearOfStudy, semester_number: semesterNumber }, matchingSections ?? [], room)
  }

  const { data: existingSubjects, error: lookupError } = await client
    .from('subjects')
    .select('id, subject_code, branch_id, year_of_study, semester_number')
    .eq('branch_id', selectedBranchId)
  if (lookupError) throw new Error(lookupError.message)

  const normalizedCode = values.subject_code.trim().toLowerCase()
  const duplicate = (existingSubjects ?? []).some((subject) => (
    subject.id !== id
    && subject.subject_code.trim().toLowerCase() === normalizedCode
    && String(subject.branch_id) === String(selectedBranchId)
    && Number(subject.year_of_study) === yearOfStudy
    && Number(subject.semester_number) === semesterNumber
  ))
  if (duplicate) {
    throw new Error('This subject code already exists for the selected branch, year, and semester.')
  }

  const normalizedValues = valuesForSelectedBranch({
    ...values,
    year_of_study: yearOfStudy,
    semester_number: semesterNumber,
    subject_type: subjectType,
    activity_type: activityType,
    abbreviation: String(values.abbreviation ?? '').trim().toUpperCase() || generateSubjectAbbreviation(values.subject_name, subjectType),
    classroom_id: classroomId,
    is_active: values.is_active === true,
  }, selectedBranchId)
  if (id) return updateBranchRecord(client, 'subjects', id, selectedBranchId, normalizedValues, 'subject')
  const { error } = await client.from('subjects').insert({
        id: crypto.randomUUID(),
        ...normalizedValues,
        created_at: new Date().toISOString(),
      })
  if (error) {
    if (error.code === '23505') {
      throw new Error('This subject code already exists for the selected branch, year, and semester.')
    }
    throw new Error(error.message)
  }
}

export async function deleteSubject(id, selectedBranchId, client = supabase) {
  return deleteBranchRecord(client, 'subjects', id, selectedBranchId, 'subject')
}

export async function setSubjectActive(id, isActive, selectedBranchId, client = supabase) {
  return updateBranchRecord(client, 'subjects', id, selectedBranchId, { is_active: isActive }, 'subject')
}
