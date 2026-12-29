import { supabase } from './supabase.js'
import { minutesFrom24HourTime } from '../utils/timeFormat.js'
import { deleteBranchRecord, filterRowsByBranch, updateBranchRecord, valuesForSelectedBranch } from './branchScopedData.js'

function throwIfError({ error }) {
  if (error) throw new Error(error.message)
}

function isMissingDemoColumn(error) {
  return error?.code === '42703' || /is_demo|column.*does not exist/i.test(error?.message ?? '')
}

async function getRegularTimeSlots(selectedBranchId, client = supabase) {
  if (!selectedBranchId) return []
  const result = await client.from('time_slots').select('*')
    .eq('branch_id', selectedBranchId)
    .eq('is_demo', false)
    .order('day_of_week').order('slot_order')
  if (result.error) throw new Error(result.error.message)
  return result.data ?? []
}

export async function getAcademicSetupData(selectedBranchId, client = supabase) {
  const sectionQuery = client.from('class_sections').select('*').order('year_of_study').order('semester_number').order('section_name')
  const scopedSectionQuery = selectedBranchId ? sectionQuery.eq('branch_id', selectedBranchId) : null
  const results = await Promise.all([
    client.from('academic_years').select('*').order('start_date', { ascending: false }),
    client.from('branches').select('*').order('code'),
    scopedSectionQuery ?? Promise.resolve({ data: [], error: null }),
    getRegularTimeSlots(selectedBranchId, client),
  ])

  results.slice(0, 3).forEach(throwIfError)
  return {
    academicYears: results[0].data ?? [],
    branches: results[1].data ?? [],
    classSections: filterRowsByBranch(results[2].data, selectedBranchId),
    timeSlots: results[3] ?? [],
  }
}

export async function saveAcademicYear(values, id = null) {
  if (values.is_active) {
    const { error } = await supabase
      .from('academic_years')
      .update({ is_active: false })
      .eq('is_active', true)
    if (error) throw new Error(error.message)
  }

  const query = id
    ? supabase.from('academic_years').update(values).eq('id', id)
    : supabase.from('academic_years').insert(values)
  const { error } = await query
  if (error) throw new Error(error.message)
}

export async function deleteAcademicYear(id) {
  const { data: year, error: yearError } = await supabase
    .from('academic_years')
    .select('id, name')
    .eq('id', id)
    .maybeSingle()
  if (yearError) throw new Error(`Could not verify the academic year before deleting it: ${yearError.message}`)
  if (!year) throw new Error('The academic year was not found or is not visible to the signed-in administrator. It was not deleted.')

  const { data: sections, error: sectionError } = await supabase
    .from('class_sections')
    .select('id, section_name')
    .eq('academic_year_id', id)
  if (sectionError) throw new Error(`Could not check class-section references for academic year ${year.name}: ${sectionError.message}`)
  if (sections?.length) {
    const names = sections.map((section) => section.section_name || section.id).join(', ')
    throw new Error(`Cannot delete academic year ${year.name}: ${sections.length} class section${sections.length === 1 ? '' : 's'} still reference it (${names}). Reassign or remove those sections manually first. No records were deleted.`)
  }

  const { data: deletedRows, error } = await supabase
    .from('academic_years')
    .delete()
    .eq('id', id)
    .select('id')
  if (error) {
    if (error.code === '23503') {
      const referencedTable = error.message.match(/violates foreign key constraint .*? on table ["']?([a-zA-Z0-9_.]+)/i)?.[1]
      const tableText = referencedTable ? ` Records in ${referencedTable} still reference this year.` : ''
      const details = [error.message, error.details].filter(Boolean).join(' ')
      throw new Error(`Cannot delete academic year ${year.name} because dependent records still reference it.${tableText} Supabase details: ${details}`)
    }
    if (error.code === '42501') {
      throw new Error(`Supabase denied deletion of academic year ${year.name}. Confirm that the signed-in account has an academic_years DELETE policy through admin_users. ${error.message}`)
    }
    throw new Error(`Could not delete academic year ${year.name}: ${error.message}`)
  }
  if (!deletedRows?.length) {
    throw new Error(`Supabase did not delete academic year ${year.name}. The record may have changed, or the signed-in administrator's RLS DELETE policy did not allow this operation. No dependent records were deleted.`)
  }
}

export async function saveBranch(values, id = null) {
  const query = id
    ? supabase.from('branches').update(values).eq('id', id)
    : supabase.from('branches').insert(values)
  const { error } = await query
  if (error) throw new Error(error.message)
}

export async function deleteBranch(id) {
  const { error } = await supabase.from('branches').delete().eq('id', id)
  if (error) throw new Error(error.message)
}

export async function saveClassSection(values, id = null, selectedBranchId, client = supabase) {
  const sectionValues = valuesForSelectedBranch(values, selectedBranchId)
  if (id) return updateBranchRecord(client, 'class_sections', id, selectedBranchId, sectionValues, 'class section')
  const { error } = await client.from('class_sections').insert(sectionValues)
  if (error) throw new Error(error.message)
}

export async function deleteClassSection(id, selectedBranchId, client = supabase) {
  return deleteBranchRecord(client, 'class_sections', id, selectedBranchId, 'class section')
}

export async function saveTimeSlots(branchId, days, daySlots, client = supabase) {
  if (!branchId) throw new Error('Select a branch before saving its schedule.')
  const normalizedDays = [...new Set(days.map(Number))].sort((a, b) => a - b)
  if (normalizedDays.length === 0 || normalizedDays.some((day) => !Number.isInteger(day) || day < 1 || day > 6)) {
    throw new Error('Select at least one valid working day from Monday through Saturday.')
  }
  const slots = [...daySlots].sort((left, right) => left.day_of_week - right.day_of_week || left.slot_order - right.slot_order)
  const slotsByDay = new Map(normalizedDays.map((day) => [day, slots.filter((slot) => Number(slot.day_of_week) === day)]))
  for (const [day, dayPeriods] of slotsByDay) {
    let previousEnd = null
    let teachingCount = 0
    for (let index = 0; index < dayPeriods.length; index += 1) {
      const period = dayPeriods[index]
      const start = minutesFrom24HourTime(period.start_time)
      const end = minutesFrom24HourTime(period.end_time)
      if (Number(period.slot_order) !== index + 1 || start === null || end === null || end <= start
        || (period.is_break && period.period_number !== null)
        || (!period.is_break && Number(period.period_number) !== ++teachingCount)
        || (period.is_break && period.is_enabled !== false && previousEnd !== null && start < previousEnd)
        || (!period.is_break && previousEnd !== null && start < previousEnd)) {
        throw new Error(`Day ${day} needs sequential slots and teaching classes, valid times, and no overlap between enabled slots.`)
      }
      if (!period.is_break || period.is_enabled !== false) previousEnd = end
    }
    if (teachingCount < 1 || teachingCount > 12) {
      throw new Error(`Day ${day} must have between one and twelve teaching classes. Break blocks do not count as teaching classes.`)
    }
  }
  if (slotsByDay.size !== normalizedDays.length || [...slotsByDay.values()].some((items) => !items.some((period) => !period.is_break))) {
    throw new Error('Mark at least one time block as a teaching class before saving the schedule.')
  }

  const { error: saveError } = await client.rpc('save_day_specific_time_slots', {
    p_branch_id: branchId,
    p_day_periods: slots.map((period) => ({
      day_of_week: period.day_of_week,
      slot_order: period.slot_order,
      period_number: period.period_number,
      start_time: period.start_time,
      end_time: period.end_time,
      is_break: period.is_break === true,
      is_enabled: period.is_enabled !== false,
    })),
  })
  if (saveError) throw new Error(saveError.message)

  const { data: saved, error: verifyError } = await client.from('time_slots')
    .select('day_of_week, slot_order, period_number, start_time, end_time, is_break, is_enabled, is_demo')
    .eq('branch_id', branchId)
    .eq('is_demo', false)
    .order('day_of_week').order('slot_order')
  if (verifyError) throw new Error(`Schedule was submitted, but saved time slots could not be verified: ${verifyError.message}`)
  const savedForSubmittedDays = (saved ?? []).filter((slot) => normalizedDays.includes(Number(slot.day_of_week)))
  const savedByKey = new Map(savedForSubmittedDays.map((slot) => [`${slot.day_of_week}:${slot.slot_order}`, slot]))
  const mismatched = slots.some((period) => {
    const day = Number(period.day_of_week)
    const row = savedByKey.get(`${day}:${period.slot_order}`)
    return !row
      || row.period_number !== period.period_number
      || row.start_time?.slice(0, 5) !== period.start_time
      || row.end_time?.slice(0, 5) !== period.end_time
      || row.is_break !== period.is_break
      || row.is_enabled !== (period.is_enabled !== false)
  })
  if (mismatched || savedForSubmittedDays.length !== slots.length) {
    throw new Error('The saved schedule does not match the current form. Check the time_slots table permissions and refresh Academic Setup before retrying.')
  }
}
