import { useEffect, useMemo, useState } from 'react'
import { downloadFacultyTimetablePdf } from '../../utils/facultyTimetablePdf.js'
import { getFacultyTimetable, getFacultyTimetableOptions } from '../../services/timetableApi.js'
import { buildTimetableColumns } from '../../utils/timetableColumns.js'
import { TimetableDayRow } from '../../components/TimetableDayRow.js'
import '../../styles/facultyTimetable.css'
import { useBranch } from '../../context/BranchContext.jsx'
import { BRAND_NAME } from '../../branding.js'
import { getTimetableDisplayDetails } from '../../services/timetableDisplayDetails.js'
import { getTimetableSubjectLabel } from '../../utils/timetableSubjectLabel.js'
import { formatTimetableSlotTiming, withSequentialClassLabels } from '../../utils/timetableDisplayFormatting.js'

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

export default function FacultyTimetablePage() {
  const { selectedBranchId, selectedBranch } = useBranch()
  const [options, setOptions] = useState({ academic_years: [], faculty: [] })
  const [yearId, setYearId] = useState('')
  const [facultyId, setFacultyId] = useState('')
  const [yearOfStudy, setYearOfStudy] = useState('')
  const [semesterNumber, setSemesterNumber] = useState('')
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [downloading, setDownloading] = useState(false)

  useEffect(() => {
    let cancelled = false
    setOptions({ academic_years: [], faculty: [] }); setData(null); setYearId(''); setFacultyId(''); setError(''); setLoading(true)
    if (!selectedBranchId) { setLoading(false); return () => { cancelled = true } }
    getFacultyTimetableOptions(selectedBranchId).then((result) => {
      if (cancelled) return
      setOptions(result)
      setYearId('')
      setFacultyId(result.faculty[0]?.id || '')
      setYearOfStudy('')
      setSemesterNumber('')
    }).catch((reason) => { if (!cancelled) setError(reason.message) }).finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [selectedBranchId])

  useEffect(() => {
    if (!yearId || !facultyId || !yearOfStudy || !semesterNumber) { setData(null); return }
    let cancelled = false
    setLoading(true); setError('')
    getFacultyTimetable(selectedBranchId, yearId, facultyId, yearOfStudy, semesterNumber).then(async (result) => {
      const details = await getTimetableDisplayDetails(result.entries, selectedBranchId)
      const entries = result.entries.map((entry) => ({
        ...entry,
        abbreviation: details.subjects.get(String(entry.subject_id))?.abbreviation ?? '',
      }))
      if (!cancelled) setData({ ...result, entries })
    })
      .catch((reason) => { if (!cancelled) setError(reason.message) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [selectedBranchId, yearId, facultyId, yearOfStudy, semesterNumber])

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
    <header className="faculty-timetable-heading"><div><p className="eyebrow">Saved schedule view</p><h1>Faculty Timetable</h1><p className="page-subtitle">{selectedBranch?.name || 'Selected branch'} assignments from saved timetables.</p></div>
      <button className="secondary-button" type="button" onClick={download} disabled={!data || loading || downloading || data.academic_year?.id !== yearId || data.year_of_study !== Number(yearOfStudy) || data.semester_number !== Number(semesterNumber)}>{downloading ? 'Preparing PDF…' : 'Download PDF'}</button></header>
    <section className="faculty-timetable-controls" aria-label="Timetable selection">
      <label>Academic session<select value={yearId} onChange={(event) => setYearId(event.target.value)}><option value="">Select academic session</option>{options.academic_years.map((year) => <option key={year.id} value={year.id}>{year.name}{year.is_active ? ' (Active)' : ''}</option>)}</select></label>
      <label>Year of study<select value={yearOfStudy} onChange={(event) => setYearOfStudy(event.target.value)}>{[1, 2, 3, 4].map((year) => <option key={year} value={year}>{['', '1st', '2nd', '3rd', '4th'][year]} Year</option>)}</select></label>
      <label>Semester<select value={semesterNumber} onChange={(event) => setSemesterNumber(event.target.value)}><option value="">Select semester</option><option value="1">Semester 1</option><option value="2">Semester 2</option></select></label>
      <label>Active faculty<select value={facultyId} onChange={(event) => setFacultyId(event.target.value)}><option value="">Select faculty</option>{options.faculty.map((member) => <option key={member.id} value={member.id}>{member.full_name}</option>)}</select></label>
    </section>
    {error && <p className="faculty-timetable-message error" role="alert">{error}</p>}
    {loading && <p role="status">Loading saved faculty timetable…</p>}
    {!loading && !error && options.academic_years.length > 0 && facultyId && (!yearId || !yearOfStudy || !semesterNumber) && <p className="faculty-timetable-message" role="status">Select an academic session, year of study, and semester to view the timetable.</p>}
    {!loading && data && <>
      <div className="faculty-timetable-summary"><strong>{data.faculty.full_name}</strong><span>{data.academic_year.name} · {['', '1st', '2nd', '3rd', '4th'][Number(yearOfStudy)]} Year · Semester {semesterNumber}</span><span>{data.entries.length} assignment{data.entries.length === 1 ? '' : 's'}</span></div>
      {data.conflicts.length > 0 && <section className="faculty-conflicts" role="alert"><h2>Scheduling conflicts found</h2><ul>{data.conflicts.map((conflict, index) => <li key={`${conflict.first_entry_id}-${conflict.second_entry_id}-${index}`}>{DAYS[conflict.day_of_week - 1]}: {conflict.message}</li>)}</ul></section>}
      {data.mixed_branch_run_ids?.length > 0 && <p className="faculty-timetable-message" role="note">Some legacy saved versions contain multiple branches. Only assignments in the selected branch are shown.</p>}
      {data.entries.length === 0 && <p className="faculty-timetable-message">No saved timetable entries were found for {data.academic_year.name}, {['', '1st', '2nd', '3rd', '4th'][Number(yearOfStudy)]} Year, Semester {semesterNumber}.</p>}
      {data.entries.length > 0 && columns.length > 0 && <div className="faculty-timetable-scroll"><table className="faculty-timetable-grid"><thead><tr><th>Day</th>{periodHeaders.map((column) => <th key={column.is_break ? column.slot_order : `period-${column.period_number}`} className={column.is_break ? 'break-heading' : ''}><span>{column.display_label}</span><small>{formatTimetableSlotTiming(column)}</small></th>)}</tr></thead><tbody>{DAYS.slice(0, Math.max(6, ...columns.flatMap((column) => [...(column.day_slots?.keys() || [])]))).map((day, dayIndex) => <TimetableDayRow
        key={day}
        day={day}
        dayNumber={dayIndex + 1}
        entries={data.entries}
        periods={columns}
        getEntryClassName={(entry) => conflictEntryIds.has(entry.id) ? 'conflict-cell' : ''}
        renderEntryContent={(entry, span) => <>
          <strong>{getTimetableSubjectLabel(entry)}</strong>
          <span>{entry.branch_name} · {entry.section_name}</span>
          <span>{entry.classroom || 'Classroom unavailable'}</span>
          {entry.subject_type === 'lab' && entry.faculty_role && <span className="faculty-lab-roles"><span>Your role: {entry.faculty_role}</span></span>}
          {span > 1 && <span className="duration-label">Class {entry.period_number}–Class {Number(entry.period_number) + span - 1}</span>}
        </>}
      />)}</tbody></table></div>}
      {data.selected_run_ids.length > 1 && <p className="run-selection-note">Schedule assembled from the newest saved timetable version for each section ({data.selected_run_ids.length} runs).</p>}
    </>}
    {!loading && (!options.academic_years.length || !options.faculty.length) && <p className="faculty-timetable-message">Add an academic year and an active faculty member to view a timetable.</p>}
  </main>
}
