import { useEffect, useMemo, useState } from 'react'
import { downloadFacultyTimetablePdf } from '../../utils/facultyTimetablePdf.js'
import { getFacultySelfTimetable, getFacultySelfTimetableOptions } from '../../services/timetableApi.js'
import { buildTimetableColumns } from '../../utils/timetableColumns.js'
import { TimetableDayRow } from '../../components/TimetableDayRow.js'
import '../../styles/facultyTimetable.css'
import { BRAND_NAME } from '../../branding.js'
import { getTimetableSubjectLabel } from '../../utils/timetableSubjectLabel.js'
import { formatTimetableSlotTiming, withSequentialClassLabels } from '../../utils/timetableDisplayFormatting.js'

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

export default function MyFacultyTimetablePage() {
  const [options, setOptions] = useState({ academic_years: [], years_of_study: [], semesters: [1, 2] })
  const [yearId, setYearId] = useState('')
  const [yearOfStudy, setYearOfStudy] = useState('')
  const [semesterNumber, setSemesterNumber] = useState('')
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [downloading, setDownloading] = useState(false)

  useEffect(() => {
    let cancelled = false
    getFacultySelfTimetableOptions().then((result) => {
      if (cancelled) return
      setOptions(result)
      const savedDefaultYear = result.academic_years.find((year) => String(year.id) === String(result.default_academic_year_id))
      setYearId(savedDefaultYear?.id || '')
      if (result.years_of_study.some((year) => Number(year) === Number(result.default_year_of_study))) setYearOfStudy(String(result.default_year_of_study))
      if ([1, 2].includes(Number(result.default_semester))) setSemesterNumber(String(result.default_semester))
    }).catch((reason) => { if (!cancelled) setError(reason.message) }).finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    if (!yearId || !yearOfStudy || !semesterNumber) { setData(null); return }
    let cancelled = false
    setLoading(true); setError(''); setData(null)
    getFacultySelfTimetable(yearId, yearOfStudy, semesterNumber).then((result) => { if (!cancelled) setData(result) })
      .catch((reason) => { if (!cancelled) setError(reason.message) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [yearId, yearOfStudy, semesterNumber])

  const columns = useMemo(() => buildTimetableColumns((data?.periods || []).filter((slot) => !slot.is_break), (data?.periods || []).filter((slot) => slot.is_break)), [data])
  const periodHeaders = useMemo(() => withSequentialClassLabels(columns), [columns])
  const conflictEntryIds = useMemo(() => new Set((data?.conflicts || []).flatMap((item) => [item.first_entry_id, item.second_entry_id])), [data])

  async function download() {
    setDownloading(true)
    try { await downloadFacultyTimetablePdf(data, { collegeName: import.meta.env.VITE_COLLEGE_NAME || BRAND_NAME }) }
    catch (reason) { setError(reason.message) }
    finally { setDownloading(false) }
  }

  return <main className="faculty-timetable-page">
    <header className="faculty-timetable-heading"><div><p className="eyebrow">Saved schedule view</p><h1>My Timetable</h1><p className="page-subtitle">Your assignments from the selected saved academic period.</p></div>
      <button className="secondary-button" type="button" onClick={download} disabled={!data || loading || downloading || data.academic_year?.id !== yearId || data.year_of_study !== Number(yearOfStudy) || data.semester_number !== Number(semesterNumber)}>{downloading ? 'Preparing PDF…' : 'Download PDF'}</button></header>
    <section className="faculty-timetable-controls" aria-label="Timetable selection">
      <label>Academic session<select value={yearId} onChange={(event) => setYearId(event.target.value)}><option value="">Select academic session</option>{options.academic_years.map((year) => <option key={year.id} value={year.id}>{year.name}{year.is_active ? ' (Active)' : ''}</option>)}</select></label>
      <label>Year of study<select value={yearOfStudy} onChange={(event) => setYearOfStudy(event.target.value)}><option value="">Select year of study</option>{options.years_of_study.map((year) => <option key={year} value={year}>{['', '1st', '2nd', '3rd', '4th'][Number(year)]} Year</option>)}</select></label>
      <label>Semester<select value={semesterNumber} onChange={(event) => setSemesterNumber(event.target.value)}><option value="">Select semester</option>{options.semesters.map((semester) => <option key={semester} value={semester}>Semester {semester}</option>)}</select></label>
    </section>
    {error && <p className="faculty-timetable-message error" role="alert">{error}</p>}
    {loading && <p role="status">Loading your saved timetable…</p>}
    {!loading && data && <>
      <div className="faculty-timetable-summary"><strong>{data.faculty.full_name}</strong><span>{data.academic_year.name} · {['', '1st', '2nd', '3rd', '4th'][Number(yearOfStudy)]} Year · Semester {semesterNumber}</span><span>{data.entries.length} assignment{data.entries.length === 1 ? '' : 's'}</span></div>
      {data.entries.length === 0 && <p className="faculty-timetable-message" role="status">No saved timetable exists for {data.academic_year.name}, {['', '1st', '2nd', '3rd', '4th'][Number(yearOfStudy)]} Year, Semester {semesterNumber}.</p>}
      {data.conflicts.length > 0 && <section className="faculty-conflicts" role="alert"><h2>Scheduling conflicts found</h2><ul>{data.conflicts.map((conflict, index) => <li key={`${conflict.first_entry_id}-${conflict.second_entry_id}-${index}`}>{DAYS[conflict.day_of_week - 1]}: {conflict.message}</li>)}</ul></section>}
      {data.entries.length > 0 && columns.length > 0 && <div className="faculty-timetable-scroll"><table className="faculty-timetable-grid"><thead><tr><th>Day</th>{periodHeaders.map((column) => <th key={column.is_break ? column.slot_order : `period-${column.period_number}`} className={column.is_break ? 'break-heading' : ''}><span>{column.display_label}</span><small>{formatTimetableSlotTiming(column)}</small></th>)}</tr></thead><tbody>{DAYS.slice(0, Math.max(6, ...columns.flatMap((column) => [...(column.day_slots?.keys() || [])]))).map((day, dayIndex) => <TimetableDayRow
        key={day} day={day} dayNumber={dayIndex + 1} entries={data.entries} periods={columns}
        getEntryClassName={(entry) => conflictEntryIds.has(entry.id) ? 'conflict-cell' : ''}
        renderEntryContent={(entry, span) => <><strong>{getTimetableSubjectLabel(entry)}</strong><span>{entry.branch_name} · {entry.section_name}</span><span>{entry.classroom || 'Classroom unavailable'}</span>{entry.subject_type === 'lab' && entry.faculty_role && <span className="faculty-lab-roles"><span>Your role: {entry.faculty_role}</span></span>}{span > 1 && <span className="duration-label">Class {entry.period_number}–Class {Number(entry.period_number) + span - 1}</span>}</>}
      />)}</tbody></table></div>}
      {data.selected_run_ids.length > 1 && <p className="run-selection-note">Schedule assembled from the newest saved timetable version for each section ({data.selected_run_ids.length} runs).</p>}
    </>}
    {!loading && !options.academic_years.length && !error && <p className="faculty-timetable-message" role="status">No academic sessions are available.</p>}
    {!loading && options.academic_years.length > 0 && !options.years_of_study.length && <p className="faculty-timetable-message" role="status">No saved timetable assignments are linked to your faculty account.</p>}
    {!loading && options.academic_years.length > 0 && options.years_of_study.length > 0 && (!yearId || !yearOfStudy || !semesterNumber) && <p className="faculty-timetable-message" role="status">Select an academic session, year of study, and semester to view your timetable.</p>}
  </main>
}
