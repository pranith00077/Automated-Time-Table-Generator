import { supabase } from './supabase.js'

const idsFor = (entries, key) => [...new Set((entries || []).map((entry) => entry[key]).filter(Boolean).map(String))]

function missingOptionalColumn(error, name) {
  return ['42703', 'PGRST204'].includes(error?.code) && String(error.message || '').toLowerCase().includes(name)
}

export async function getTimetableDisplayDetails(entries, branchId, client = supabase) {
  const subjectIds = idsFor(entries, 'subject_id')
  const facultyIds = [...new Set((entries || []).flatMap((entry) => [entry.faculty_id, ...(entry.assistant_faculty || []).map((item) => item.faculty_id)]).filter(Boolean).map(String))]
  const [subjectResult, facultyWithPhoneResult] = await Promise.all([
    subjectIds.length
      ? client.from('subjects').select('id, abbreviation, subject_type').eq('branch_id', branchId).in('id', subjectIds)
      : Promise.resolve({ data: [], error: null }),
    facultyIds.length
      ? client.from('faculty').select('id, full_name, email, phone').in('id', facultyIds)
      : Promise.resolve({ data: [], error: null }),
  ])
  let subjectRows = subjectResult.data
  if (subjectResult.error && missingOptionalColumn(subjectResult.error, 'abbreviation')) {
    const fallback = await client.from('subjects').select('id, subject_type').eq('branch_id', branchId).in('id', subjectIds)
    if (fallback.error) throw new Error(fallback.error.message)
    subjectRows = fallback.data
  } else if (subjectResult.error) {
    throw new Error(subjectResult.error.message)
  }

  let facultyRows = facultyWithPhoneResult.data
  if (facultyWithPhoneResult.error && missingOptionalColumn(facultyWithPhoneResult.error, 'phone')) {
    const fallback = await client.from('faculty').select('id, full_name, email').in('id', facultyIds)
    if (fallback.error) throw new Error(fallback.error.message)
    facultyRows = fallback.data
  } else if (facultyWithPhoneResult.error) {
    throw new Error(facultyWithPhoneResult.error.message)
  }

  return {
    subjects: new Map((subjectRows || []).map((subject) => [String(subject.id), subject])),
    faculty: new Map((facultyRows || []).map((member) => [String(member.id), member])),
  }
}
