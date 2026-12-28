import { useEffect, useMemo, useState } from 'react'
import { downloadFacultyTimetablePdf } from '../../utils/facultyTimetablePdf.js'
import { getFacultyTimetable, getFacultyTimetableOptions } from '../../services/timetableApi.js'
import { buildTimetableColumns } from '../../utils/timetableColumns.js'
import '../../styles/facultyTimetable.css'
import { useBranch } from '../../context/BranchContext.jsx'

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

export default function FacultyTimetablePage() {
  const { selectedBranchId, selectedBranch } = useBranch()
  const [options, setOptions] = useState({ academic_years: [], faculty: [] })
  const [yearId, setYearId] = useState('')
  const [facultyId, setFacultyId] = useState('')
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
      setYearId(result.academic_years.find((year) => year.is_active)?.id || result.academic_years[0]?.id || '')
      setFacultyId(result.faculty[0]?.id || '')
    }).catch((reason) => { if (!cancelled) setError(reason.message) }).finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [selectedBranchId])

  useEffect(() => {
    if (!yearId || !facultyId) { setData(null); return }
    let cancelled = false
    setLoading(true); setError('')
    getFacultyTimetable(selectedBranchId, yearId, facultyId).then((result) => { if (!cancelled) setData(result) })
      .catch((reason) => { if (!cancelled) setError(reason.message) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [selectedBranchId, yearId, facultyId])

  const columns = useMemo(() => buildTimetableColumns((data?.periods || []).filter((slot) => !slot.is_break), (data?.periods || []).filter((slot) => slot.is_break)), [data])
  const entriesByCell = useMemo(() => {
    const cells = new Map()
    for (const entry of data?.entries || []) {
      const periods = Array.from({ length: Math.max(1, Number(entry.period_count) || 1) }, (_, index) => Number(entry.period_number) + index)
      for (const period of periods) cells.set(`${entry.day_of_week}:${period}`, entry)
    }
    return cells
  }, [data])
  const conflictEntryIds = useMemo(() => new Set((data?.conflicts || []).flatMap((item) => [item.first_entry_id, item.second_entry_id])), [data])

  async function download() {
    setDownloading(true)
    try { await downloadFacultyTimetablePdf(data, { collegeName: import.meta.env.VITE_COLLEGE_NAME || '' }) }
    catch (reason) { setError(reason.message) }
    finally { setDownloading(false) }
  }

  return <main className="faculty-timetable-page">
    <header className="faculty-timetable-heading"><div><p className="eyebrow">Saved schedule view</p><h1>Faculty Timetable</h1><p className="page-subtitle">{selectedBranch?.name || 'Selected branch'} assignments from saved timetables.</p></div>
      <button className="secondary-button" type="button" onClick={download} disabled={!data || downloading}>{downloading ? 'Preparing PDF…' : 'Download PDF'}</button></header>
    <section className="faculty-timetable-controls" aria-label="Timetable selection">
      <label>Academic year<select value={yearId} onChange={(event) => setYearId(event.target.value)}><option value="">Select academic year</option>{options.academic_years.map((year) => <option key={year.id} value={year.id}>{year.name}{year.is_active ? ' (Active)' : ''}</option>)}</select></label>
      <label>Active faculty<select value={facultyId} onChange={(event) => setFacultyId(event.target.value)}><option value="">Select faculty</option>{options.faculty.map((member) => <option key={member.id} value={member.id}>{member.full_name}</option>)}</select></label>
    </section>
    {error && <p className="faculty-timetable-message error" role="alert">{error}</p>}
    {loading && <p role="status">Loading saved faculty timetable…</p>}
    {!loading && data && <>
      <div className="faculty-timetable-summary"><strong>{data.faculty.full_name}</strong><span>{data.academic_year.name}</span><span>{data.entries.length} assignment{data.entries.length === 1 ? '' : 's'}</span></div>
      {data.conflicts.length > 0 && <section className="faculty-conflicts" role="alert"><h2>Scheduling conflicts found</h2><ul>{data.conflicts.map((conflict, index) => <li key={`${conflict.first_entry_id}-${conflict.second_entry_id}-${index}`}>{DAYS[conflict.day_of_week - 1]}: {conflict.message}</li>)}</ul></section>}
      {data.mixed_branch_run_ids?.length > 0 && <p className="faculty-timetable-message" role="note">Some legacy saved versions contain multiple branches. Only assignments in the selected branch are shown.</p>}
      {data.entries.length === 0 && <p className="faculty-timetable-message">No saved timetable entries were found for this faculty member in the selected academic year.</p>}
      {columns.length > 0 && <div className="faculty-timetable-scroll"><table className="faculty-timetable-grid"><thead><tr><th>Day</th>{columns.map((column) => <th key={column.is_break ? column.slot_order : `period-${column.period_number}`} className={column.is_break ? 'break-heading' : ''}>{column.is_break ? 'Break' : `Period ${column.period_number}`}{column.is_break && <small>{column.start_time}–{column.end_time}</small>}</th>)}</tr></thead><tbody>{DAYS.slice(0, Math.max(6, ...columns.flatMap((column) => [...(column.day_slots?.keys() || [])]))).map((day, dayIndex) => <tr key={day}><th scope="row">{day}</th>{columns.map((column) => {
        const daySlot = column.day_slots?.get(dayIndex + 1)
        if (column.is_break) return <td key={`${day}-${column.slot_order}`} className={daySlot ? 'break-cell' : 'free-cell'}>{daySlot && <><strong>BREAK</strong><small>{daySlot.start_time}–{daySlot.end_time}</small></>}</td>
        const entry = entriesByCell.get(`${dayIndex + 1}:${column.period_number}`)
        return <td key={`${day}-P${column.period_number}`} className={entry ? conflictEntryIds.has(entry.id) ? 'class-cell conflict-cell' : 'class-cell' : 'free-cell'}>{entry ? <><small>{daySlot?.start_time}–{daySlot?.end_time}</small><strong>{entry.subject_name}</strong><span>{entry.branch_name} · {entry.section_name}</span><span>{entry.classroom || 'Classroom unavailable'}</span>{Number(entry.period_count) > 1 && <span className="duration-label">{entry.period_count} periods</span>}</> : <><small>{daySlot?.start_time}–{daySlot?.end_time}</small><span>Free</span></>}</td>
      })}</tr>)}</tbody></table></div>}
      {data.selected_run_ids.length > 1 && <p className="run-selection-note">Schedule assembled from the newest saved timetable version for each section ({data.selected_run_ids.length} runs).</p>}
    </>}
    {!loading && (!options.academic_years.length || !options.faculty.length) && <p className="faculty-timetable-message">Add an academic year and an active faculty member to view a timetable.</p>}
  </main>
}
