import { supabase } from './supabase.js'

const apiBaseUrl = (import.meta.env.VITE_API_BASE_URL || 'http://localhost:8000').replace(/\/$/, '')

export async function validateTimetable(branchId, sectionIds) {
  const { data: { session }, error: sessionError } = await supabase.auth.getSession()
  if (sessionError) throw new Error(sessionError.message)
  if (!session?.access_token) throw new Error('Sign in as an administrator before validating timetable data.')

  const response = await fetch(`${apiBaseUrl}/api/timetable/validate`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${session.access_token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ branch_id: branchId, section_ids: sectionIds }),
  })

  let result
  try {
    result = await response.json()
  } catch {
    throw new Error(`Timetable API returned an unreadable response (HTTP ${response.status}).`)
  }
  if (!response.ok) {
    const detail = typeof result.detail === 'string' ? result.detail : `Request failed (HTTP ${response.status}).`
    throw new Error(detail)
  }
  return result
}

export async function generateTimetablePreview(branchId, academicYearId, sectionIds) {
  const { data: { session }, error: sessionError } = await supabase.auth.getSession()
  if (sessionError) throw new Error(sessionError.message)
  if (!session?.access_token) throw new Error('Sign in as an administrator before generating a timetable preview.')

  const response = await fetch(`${apiBaseUrl}/api/timetable/generate-preview`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${session.access_token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ branch_id: branchId, academic_year_id: academicYearId, section_ids: sectionIds }),
  })

  let result
  try {
    result = await response.json()
  } catch {
    throw new Error(`Timetable API returned an unreadable response (HTTP ${response.status}).`)
  }
  if (!response.ok) {
    const detail = typeof result.detail === 'string' ? result.detail : `Request failed (HTTP ${response.status}).`
    throw new Error(detail)
  }
  return result
}

async function savedTimetableRequest(path, options = {}) {
  const { data: { session }, error: sessionError } = await supabase.auth.getSession()
  if (sessionError) throw new Error(sessionError.message)
  if (!session?.access_token) throw new Error('Sign in as an administrator to access saved timetables.')

  const response = await fetch(`${apiBaseUrl}${path}`, {
    method: options.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${session.access_token}`,
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(options.body ? { body: JSON.stringify(options.body) } : {}),
  })
  if (response.status === 204) return null
  let result
  try {
    result = await response.json()
  } catch {
    throw new Error(`Timetable API returned an unreadable response (HTTP ${response.status}).`)
  }
  if (!response.ok) {
    const detail = typeof result.detail === 'string' ? result.detail : `Request failed (HTTP ${response.status}).`
    const error = new Error(detail)
    error.status = response.status
    throw error
  }
  return result
}

export function saveTimetable(payload) {
  return savedTimetableRequest('/api/timetable/save', { method: 'POST', body: payload })
}

export function submitAdministratorTimetableFeedback(payload) {
  return savedTimetableRequest('/api/timetable/feedback/administrator', { method: 'POST', body: payload })
}

export function getFacultyFeedbackCandidates() {
  return savedTimetableRequest('/api/timetable/feedback/faculty/candidates')
}

export function submitFacultyTimetableFeedback(payload) {
  return savedTimetableRequest('/api/timetable/feedback/faculty', { method: 'POST', body: payload })
}

export function getAdministratorFeedbackHistory(filters = {}) {
  const params = new URLSearchParams()
  if (filters.branchId) params.set('branch_id', filters.branchId)
  if (filters.generationGroupId) params.set('generation_group_id', filters.generationGroupId)
  if (filters.candidateSignature) params.set('candidate_signature', filters.candidateSignature)
  const query = params.size ? `?${params}` : ''
  return savedTimetableRequest(`/api/timetable/feedback/administrator/history${query}`)
}

export function getFacultyIdentityMappings() {
  return savedTimetableRequest('/api/admin/faculty-mappings')
}

export function createFacultyIdentityMapping(payload) {
  return savedTimetableRequest('/api/admin/faculty-mappings', { method: 'POST', body: payload })
}

export function updateFacultyIdentityMapping(mappingId, payload) {
  return savedTimetableRequest(`/api/admin/faculty-mappings/${encodeURIComponent(mappingId)}`, { method: 'PUT', body: payload })
}

export function deleteFacultyIdentityMapping(mappingId) {
  return savedTimetableRequest(`/api/admin/faculty-mappings/${encodeURIComponent(mappingId)}`, { method: 'DELETE' })
}

export function getSavedTimetables(branchId) {
  return savedTimetableRequest(`/api/timetable/saved?branch_id=${encodeURIComponent(branchId)}`)
}

export function deleteSavedTimetable(runId) {
  return savedTimetableRequest(`/api/timetable/saved/${encodeURIComponent(runId)}`, { method: 'DELETE' })
}

export function getDashboardSummary() {
  return savedTimetableRequest('/api/dashboard/summary')
}

export function getFacultyTimetableOptions(branchId) {
  return savedTimetableRequest(`/api/timetable/faculty?branch_id=${encodeURIComponent(branchId)}`)
}

export function getFacultyTimetable(branchId, academicYearId, facultyId, yearOfStudy, semesterNumber) {
  const params = new URLSearchParams({ branch_id: branchId, academic_year_id: academicYearId, faculty_id: facultyId, year_of_study: String(yearOfStudy), semester_number: String(semesterNumber) })
  return savedTimetableRequest(`/api/timetable/faculty?${params}`)
}

export function getFacultySelfTimetableOptions() {
  return savedTimetableRequest('/api/timetable/faculty/me/options')
}

export function getFacultySelfTimetable(academicYearId, yearOfStudy, semesterNumber) {
  const params = new URLSearchParams({ academic_year_id: academicYearId, year_of_study: String(yearOfStudy), semester_number: String(semesterNumber) })
  return savedTimetableRequest(`/api/timetable/faculty/me?${params}`)
}

export function getLaboratoryFacultyOptions(branchId) {
  return savedTimetableRequest(`/api/timetable/laboratory-faculty?branch_id=${encodeURIComponent(branchId)}`)
}

export function saveLaboratoryFacultyAssignment(payload) {
  return savedTimetableRequest('/api/timetable/laboratory-faculty', { method: 'PUT', body: payload })
}

export function getSavedTimetable(runId, branchId) {
  return savedTimetableRequest(`/api/timetable/saved/${encodeURIComponent(runId)}?branch_id=${encodeURIComponent(branchId)}`)
}

export function getSavedTimetableEditOptions(runId, branchId) {
  return savedTimetableRequest(`/api/timetable/saved/${encodeURIComponent(runId)}/edit-options?branch_id=${encodeURIComponent(branchId)}`)
}

export function updateSavedTimetable(runId, branchId, payload) {
  return savedTimetableRequest(`/api/timetable/saved/${encodeURIComponent(runId)}`, {
    method: 'PUT',
    body: { ...payload, branch_id: branchId },
  })
}
