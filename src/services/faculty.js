import { supabase } from './supabase.js'
import { isSectionActivityType } from '../utils/sectionActivity.js'
import {
  assertFacultyBranchEligibility,
  facultyAvailabilityValues,
  getFacultyBranchGroups,
  planBranchSubjectAssignments,
} from './facultyBranchLogic.js'
import { assertSectionBelongsToBranch } from './classroomBranchLogic.js'
import { normalizeFacultyPhone } from '../utils/facultyPhone.js'

function ensureSuccess({ error }) {
  if (error) throw new Error(error.message)
}

export async function getFacultyData(selectedBranchId, client = supabase) {
  const selectedSubjectsQuery = client.from('subjects')
    .select('id, subject_code, subject_name, branch_id, year_of_study, semester_number, subject_type, activity_type, periods_per_week, consecutive_periods, is_active')
    .order('subject_code')
  const results = await Promise.all([
    client.from('faculty').select('*').order('full_name'),
    selectedBranchId ? selectedSubjectsQuery.eq('branch_id', selectedBranchId) : Promise.resolve({ data: [], error: null }),
    client.from('faculty_subjects').select('id, faculty_id, subject_id'),
    client.from('faculty_branches').select('id, faculty_id, branch_id').order('created_at'),
    selectedBranchId
      ? client.from('time_slots').select('id, branch_id, day_of_week, slot_order, period_number, start_time, end_time, is_break, is_demo').eq('branch_id', selectedBranchId).eq('is_demo', false).order('day_of_week').order('slot_order')
      : Promise.resolve({ data: [], error: null }),
    client.from('academic_years').select('id, name, is_active').order('name'),
    client.from('class_sections').select('id, academic_year_id, branch_id, year_of_study, semester_number, section_name').order('year_of_study').order('semester_number').order('section_name'),
    client.from('section_activity_assignments').select('id, section_id, time_slot_id, day_of_week, period_number, activity_type, custom_activity_id, custom_activity_name, created_at, updated_at'),
    client.from('class_representative_coordinators').select('branch_id, academic_year_id, semester_number, faculty_id'),
  ])
  results.forEach(ensureSuccess)

  const allFaculty = results[0].data ?? []
  const facultyBranches = results[3].data ?? []
  const branchGroups = getFacultyBranchGroups(allFaculty, facultyBranches, selectedBranchId)

  return {
    faculty: branchGroups.eligible,
    otherFaculty: branchGroups.other,
    unassignedFaculty: branchGroups.unassigned,
    facultyBranches,
    subjects: results[1].data ?? [],
    facultySubjects: results[2].data ?? [],
    timeSlots: results[4].data ?? [],
    academicYears: results[5].data ?? [],
    classSections: results[6].data ?? [],
    sectionActivityAssignments: results[7].data ?? [],
    crcAssignments: results[8].data ?? [],
  }
}

export async function saveFacultyBranchEligibility(facultyId, branchId, isEligible) {
  if (!facultyId || !branchId) throw new Error('Select a faculty member and branch.')
  const { data: existing, error: lookupError } = await supabase.from('faculty_branches')
    .select('id').eq('faculty_id', facultyId).eq('branch_id', branchId).maybeSingle()
  if (lookupError) throw new Error(lookupError.message)

  if (isEligible) {
    if (existing) return
    const { error } = await supabase.from('faculty_branches').insert({
      id: crypto.randomUUID(), faculty_id: facultyId, branch_id: branchId,
    })
    if (error && error.code !== '23505') throw new Error(error.message)
    return
  }

  if (!existing) return
  const { error } = await supabase.from('faculty_branches').delete()
    .eq('id', existing.id).eq('faculty_id', facultyId).eq('branch_id', branchId)
  if (error) throw new Error(error.message)
}

export async function saveSectionActivityAssignment(values, id = null, timeSlot = null, selectedBranchId) {
  if (!selectedBranchId) throw new Error('Select a branch before changing a fixed activity.')
  if (!values.section_id) throw new Error('Select a class section.')
  if (!values.time_slot_id || !timeSlot) throw new Error('Select a configured day and class.')
  if (timeSlot.is_break) throw new Error('Break blocks cannot have a section activity.')
  if (timeSlot.is_demo) throw new Error('Demo classes cannot have a section activity.')
  if (!isSectionActivityType(values.activity_type)) throw new Error('Choose Library, No Class, or Seminar.')
  const { data: slotRecord, error: slotError } = await supabase.from('time_slots')
    .select('id, branch_id, day_of_week, period_number, start_time, end_time, is_break, is_demo')
    .eq('id', values.time_slot_id).eq('branch_id', selectedBranchId).maybeSingle()
  if (slotError) throw new Error(slotError.message)
  if (!slotRecord || slotRecord.is_demo || slotRecord.is_break) {
    throw new Error('The selected time slot is missing, is a demo slot, or is a break block.')
  }
  if (String(slotRecord.start_time).slice(0, 5) !== String(timeSlot.start_time).slice(0, 5)
    || String(slotRecord.end_time).slice(0, 5) !== String(timeSlot.end_time).slice(0, 5)) {
    throw new Error('The selected time slot changed. Refresh before saving the activity.')
  }
  if (Number(values.day_of_week) !== Number(timeSlot.day_of_week) || Number(values.period_number) !== Number(timeSlot.period_number)) {
    throw new Error('The selected day and class do not match the configured time slot.')
  }

  const { data: targetSection, error: targetSectionError } = await supabase.from('class_sections')
    .select('id, branch_id').eq('id', values.section_id).maybeSingle()
  if (targetSectionError) throw new Error(targetSectionError.message)
  assertSectionBelongsToBranch(targetSection, selectedBranchId)

  let existingAssignment = null
  if (id) {
    const { data, error } = await supabase.from('section_activity_assignments')
      .select('id, section_id').eq('id', id).maybeSingle()
    if (error) throw new Error(error.message)
    if (!data) throw new Error('The fixed activity was not found. No changes were made.')
    existingAssignment = data
    const { data: existingSection, error: existingSectionError } = await supabase.from('class_sections')
      .select('id, branch_id').eq('id', existingAssignment.section_id).maybeSingle()
    if (existingSectionError) throw new Error(existingSectionError.message)
    assertSectionBelongsToBranch(existingSection, selectedBranchId, 'fixed activity')
  }

  const { data: duplicate, error: lookupError } = await supabase
    .from('section_activity_assignments')
    .select('id')
    .eq('section_id', values.section_id)
    .eq('day_of_week', Number(values.day_of_week))
    .eq('period_number', Number(values.period_number))
    .maybeSingle()
  if (lookupError) throw new Error(lookupError.message)
  if (duplicate && duplicate.id !== id) throw new Error('This section already has an activity assigned in that class.')

  let query = id
    ? supabase.from('section_activity_assignments').update({
        section_id: values.section_id,
        time_slot_id: values.time_slot_id,
        day_of_week: Number(values.day_of_week),
        period_number: Number(values.period_number),
        activity_type: values.activity_type,
        updated_at: new Date().toISOString(),
      }).eq('id', id).eq('section_id', existingAssignment.section_id)
    : supabase.from('section_activity_assignments').insert({
        id: crypto.randomUUID(),
        section_id: values.section_id,
        time_slot_id: values.time_slot_id,
        day_of_week: Number(values.day_of_week),
        period_number: Number(values.period_number),
        activity_type: values.activity_type,
      })
  if (id) query = query.select('id').maybeSingle()
  const { data, error } = await query
  if (error?.code === '23505') throw new Error('This section already has an activity assigned in that class.')
  if (error) throw new Error(error.message)
  if (id && !data) throw new Error('The fixed activity changed while saving. No changes were made.')
}

function timeMinutes(value) {
  const match = /^(\d{2}):(\d{2})(?::\d{2})?$/.exec(String(value ?? ''))
  if (!match) return null
  const hours = Number(match[1])
  const minutes = Number(match[2])
  return hours <= 23 && minutes <= 59 ? hours * 60 + minutes : null
}

export async function saveCustomSectionActivity(values, selectedBranchId, client = supabase) {
  const activityName = String(values.activity_name ?? '').trim()
  const start = timeMinutes(values.start_time)
  const end = timeMinutes(values.end_time)
  if (!values.section_id || !selectedBranchId || !Number.isInteger(Number(values.day_of_week))
    || Number(values.day_of_week) < 1 || Number(values.day_of_week) > 6) {
    throw new Error('Select a class section, branch, and configured day.')
  }
  if (!activityName || activityName.length > 80) throw new Error('Enter an activity name between 1 and 80 characters.')
  if (start === null || end === null || end <= start) throw new Error('Choose a valid end time later than the start time.')

  const { data, error } = await client.rpc('save_custom_section_activity', {
    p_section_id: values.section_id,
    p_branch_id: selectedBranchId,
    p_day_of_week: Number(values.day_of_week),
    p_activity_name: activityName,
    p_start_time: String(values.start_time).slice(0, 5),
    p_end_time: String(values.end_time).slice(0, 5),
    p_custom_activity_id: values.custom_activity_id || null,
  })
  if (error) throw new Error(error.message)
  if (!data) throw new Error('The custom activity was not saved. Refresh and try again.')
  return data
}

export async function deleteCustomSectionActivity(customActivityId, sectionId, client = supabase) {
  if (!customActivityId || !sectionId) throw new Error('The custom activity could not be identified.')
  const { data, error } = await client.rpc('delete_custom_section_activity', {
    p_custom_activity_id: customActivityId,
    p_section_id: sectionId,
  })
  if (error) throw new Error(error.message)
  if (!Number.isInteger(data) || data < 1) throw new Error('The custom activity was not found or has already been removed.')
}

export async function deleteSectionActivityAssignment(id, selectedBranchId) {
  if (!selectedBranchId) throw new Error('Select a branch before deleting a fixed activity.')
  const { data: assignment, error: assignmentError } = await supabase.from('section_activity_assignments')
    .select('id, section_id').eq('id', id).maybeSingle()
  if (assignmentError) throw new Error(assignmentError.message)
  if (!assignment) throw new Error('The fixed activity was not found. It was not deleted.')
  const { data: section, error: sectionError } = await supabase.from('class_sections')
    .select('id, branch_id').eq('id', assignment.section_id).maybeSingle()
  if (sectionError) throw new Error(sectionError.message)
  assertSectionBelongsToBranch(section, selectedBranchId, 'fixed activity')

  const { data, error } = await supabase.from('section_activity_assignments').delete()
    .eq('id', id).eq('section_id', assignment.section_id).select('id').maybeSingle()
  if (error) throw new Error(error.message)
  if (!data) throw new Error('The fixed activity changed while deleting. It was not deleted.')
}

export async function saveFaculty(values, id = null, selectedBranchId = null) {
  if (!id && !selectedBranchId) throw new Error('Select a branch before creating a faculty member.')
  const normalizedValues = { ...values }
  if (Object.hasOwn(values, 'phone')) normalizedValues.phone = normalizeFacultyPhone(values.phone)
  const { data: existingFaculty, error: duplicateError } = await supabase
    .from('faculty')
    .select('id, employee_code')
  if (duplicateError) throw new Error(duplicateError.message)
  const duplicate = existingFaculty?.some((member) => (
    member.id !== id && member.employee_code?.trim().toLowerCase() === values.employee_code.trim().toLowerCase()
  ))
  if (duplicate) throw new Error('A faculty member with this employee ID already exists.')

  const facultyId = id ?? crypto.randomUUID()
  const query = id
    ? supabase.from('faculty').update(normalizedValues).eq('id', id)
    : supabase.from('faculty').insert({
        id: facultyId,
        ...normalizedValues,
        created_at: new Date().toISOString(),
      })
  const { error } = await query
  if (error) {
    if (error.code === '23505') throw new Error('A faculty member with this employee ID already exists.')
    throw new Error(error.message)
  }

  if (!id) {
    try {
      await saveFacultyBranchEligibility(facultyId, selectedBranchId, true)
    } catch (eligibilityError) {
      const { error: rollbackError } = await supabase.from('faculty').delete().eq('id', facultyId)
      if (rollbackError) {
        throw new Error(`Faculty was created, but branch eligibility could not be assigned (${eligibilityError.message}); cleanup also failed (${rollbackError.message}).`)
      }
      throw new Error(`Faculty creation was rolled back because branch eligibility could not be assigned: ${eligibilityError.message}`)
    }
  }
  return facultyId
}

async function facultyHasFeedback(id, client) {
  const { data, error } = await client.from('timetable_candidate_feedback')
    .select('id').eq('faculty_id', id).limit(1)
  if (error?.code === '42P01' || error?.code === 'PGRST205') return false
  if (error) throw new Error(`Faculty feedback history could not be checked: ${error.message}`)
  return Boolean(data?.length)
}

async function deactivateFaculty(id, client) {
  const { error } = await client.from('faculty').update({ is_active: false }).eq('id', id)
  if (error) throw new Error(`Historical feedback must be preserved, but the faculty record could not be deactivated: ${error.message}`)
  return { deactivated: true }
}

export async function deleteFaculty(id, client = supabase) {
  if (await facultyHasFeedback(id, client)) return deactivateFaculty(id, client)

  let { error } = await client.from('faculty').delete().eq('id', id)
  if (error?.code === '23503' && await facultyHasFeedback(id, client)) {
    return deactivateFaculty(id, client)
  }
  if (error?.code === '23503') {
    const assignments = await client.from('faculty_subjects').delete().eq('faculty_id', id)
    if (assignments.error) throw new Error(assignments.error.message)
    const availability = await client.from('faculty_availability').delete().eq('faculty_id', id)
    if (availability.error) throw new Error(availability.error.message)
    ;({ error } = await client.from('faculty').delete().eq('id', id))
  }
  if (error) throw new Error(error.message)

  const [assignments, availability] = await Promise.all([
    client.from('faculty_subjects').delete().eq('faculty_id', id),
    client.from('faculty_availability').delete().eq('faculty_id', id),
  ])
  ensureSuccess(assignments)
  ensureSuccess(availability)
  return { deactivated: false }
}

export async function getFacultyAvailability(facultyId, client = supabase) {
  const { data, error } = await client
    .from('faculty_availability')
    .select('id, faculty_id, day_of_week, period_number, is_available')
    .eq('faculty_id', facultyId)
  if (error) throw new Error(error.message)
  return data ?? []
}

export async function saveFacultySubjects(facultyId, subjectIds, selectedBranchId) {
  if (!facultyId || !selectedBranchId) throw new Error('Select a faculty member and branch before managing subject assignments.')
  const { data: eligibility, error: eligibilityError } = await supabase.from('faculty_branches')
    .select('id').eq('faculty_id', facultyId).eq('branch_id', selectedBranchId).maybeSingle()
  if (eligibilityError) throw new Error(eligibilityError.message)
  assertFacultyBranchEligibility(eligibility, facultyId, selectedBranchId)

  const { data: existing, error: loadError } = await supabase
    .from('faculty_subjects')
    .select('id, subject_id')
    .eq('faculty_id', facultyId)
  if (loadError) throw new Error(loadError.message)

  const subjectIdsToInspect = [...new Set([...(existing ?? []).map((row) => row.subject_id), ...(subjectIds ?? [])])]
  let subjects = []
  if (subjectIdsToInspect.length) {
    const { data, error } = await supabase
      .from('subjects')
      .select('id, branch_id, activity_type')
      .in('id', subjectIdsToInspect)
    if (error) throw new Error(error.message)
    subjects = data ?? []
  }

  const { removeIds, addIds } = planBranchSubjectAssignments(existing ?? [], subjects, subjectIds, selectedBranchId)

  if (removeIds.length) {
    const { error } = await supabase.from('faculty_subjects').delete().in('id', removeIds)
    if (error) throw new Error(error.message)
  }
  if (addIds.length) {
    const { error } = await supabase.from('faculty_subjects').insert(
      addIds.map((subjectId) => ({
        id: crypto.randomUUID(),
        faculty_id: facultyId,
        subject_id: subjectId,
        created_at: new Date().toISOString(),
      })),
    )
    if (error) throw new Error(error.message)
  }
}

export async function saveFacultyAvailability(facultyId, timeSlots, availabilityByKey, client = supabase) {
  const teachingSlots = timeSlots.filter((slot) => !slot.is_break)
  const slotKeys = new Set()
  for (const slot of teachingSlots) {
    const key = `${slot.day_of_week}:${slot.period_number}`
    if (slotKeys.has(key)) throw new Error('Duplicate configured time slots were found. Resolve them in Academic Setup first.')
    slotKeys.add(key)
  }
  const rows = teachingSlots.map((slot) => ({
    ...facultyAvailabilityValues(facultyId, slot, availabilityByKey[`${slot.day_of_week}:${slot.period_number}`] === true),
  }))
  if (rows.length === 0) return
  const { error } = await client.from('faculty_availability').upsert(rows, {
    onConflict: 'faculty_id,day_of_week,period_number',
  })
  if (error) throw new Error(error.message)
}

export function availabilityMatchesSlot(slot, availabilityRows) {
  return (availabilityRows ?? []).some((row) => row.is_available === true
    && Number(row.day_of_week) === Number(slot.day_of_week)
    && Number(row.period_number) === Number(slot.period_number))
}
