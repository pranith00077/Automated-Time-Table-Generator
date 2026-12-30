import { supabase } from './supabase.js'

const scopeKey = ({ branch_id, academic_year_id, semester_number }) => (
  `${branch_id}:${academic_year_id}:${Number(semester_number)}`
)

export async function saveCrcAssignment(facultyId, scope, setAsCrc, client = supabase) {
  if (!facultyId || !scope?.branch_id || !scope?.academic_year_id || ![1, 2].includes(Number(scope.semester_number))) {
    throw new Error('Select a faculty member, branch, academic year, and semester for the CRC assignment.')
  }
  const { error } = await client.rpc('set_class_representative_coordinator', {
    p_faculty_id: facultyId,
    p_branch_id: scope.branch_id,
    p_academic_year_id: scope.academic_year_id,
    p_semester_number: Number(scope.semester_number),
    p_set_as_crc: Boolean(setAsCrc),
  })
  if (error) throw new Error(error.message)
}

export async function getCrcNamesForScopes(scopes, client = supabase) {
  const uniqueScopes = [...new Map((scopes ?? [])
    .filter((scope) => scope?.branch_id && scope?.academic_year_id && [1, 2].includes(Number(scope.semester_number)))
    .map((scope) => [scopeKey(scope), scope])).values()]
  if (!uniqueScopes.length) return {}

  const branchIds = [...new Set(uniqueScopes.map((scope) => scope.branch_id))]
  const yearIds = [...new Set(uniqueScopes.map((scope) => scope.academic_year_id))]
  const { data: assignments, error: assignmentError } = await client.from('class_representative_coordinators')
    .select('branch_id, academic_year_id, semester_number, faculty_id')
    .in('branch_id', branchIds).in('academic_year_id', yearIds)
  if (assignmentError) throw new Error(assignmentError.message)

  const requestedKeys = new Set(uniqueScopes.map(scopeKey))
  const matching = (assignments ?? []).filter((assignment) => requestedKeys.has(scopeKey(assignment)))
  const facultyIds = [...new Set(matching.map((assignment) => assignment.faculty_id).filter(Boolean))]
  if (!facultyIds.length) return {}

  const { data: faculty, error: facultyError } = await client.from('faculty')
    .select('id, full_name').in('id', facultyIds)
  if (facultyError) throw new Error(facultyError.message)
  const namesById = new Map((faculty ?? []).map((member) => [String(member.id), member.full_name]))
  return Object.fromEntries(matching.map((assignment) => [scopeKey(assignment), namesById.get(String(assignment.faculty_id)) || '']))
}

export function crcScopeKey(scope) {
  return scopeKey(scope)
}
