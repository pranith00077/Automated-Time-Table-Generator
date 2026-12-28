import { supabase } from './supabase.js'
import { sectionsForBranch } from '../utils/timetableBranchScope.js'

export async function getTimetableSetupOptions(branchId) {
  if (!branchId) return { academicYears: [], classSections: [] }
  const [yearsResult, sectionsResult, branchesResult] = await Promise.all([
    supabase.from('academic_years').select('id, name, start_date, end_date, is_active').order('start_date', { ascending: false }),
    supabase.from('class_sections').select('id, academic_year_id, branch_id, year_of_study, semester_number, section_name, student_count').eq('branch_id', branchId).order('year_of_study').order('semester_number').order('section_name'),
    supabase.from('branches').select('id, name'),
  ])

  if (yearsResult.error) throw new Error(`Unable to load academic years: ${yearsResult.error.message}`)
  if (sectionsResult.error) throw new Error(`Unable to load class sections: ${sectionsResult.error.message}`)
  if (branchesResult.error) throw new Error(`Unable to load branches for class sections: ${branchesResult.error.message}`)

  const branchNames = new Map((branchesResult.data ?? []).map((branch) => [branch.id, branch.name]))
  const classSections = sectionsForBranch(sectionsResult.data, branchId).map((section) => ({
    ...section,
    branch_name: branchNames.get(section.branch_id) || null,
  }))

  return {
    academicYears: yearsResult.data ?? [],
    classSections,
  }
}
