import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ActionIconButton } from '../../components/ActionIconButton.jsx'
import {
  deleteAcademicYear,
  deleteBranch,
  deleteClassSection,
  getAcademicSetupData,
  saveAcademicYear,
  saveBranch,
  saveClassSection,
  saveTimeSlots,
} from '../../services/academicSetup.js'
import { from12HourParts, minutesFrom24HourTime, to12HourParts } from '../../utils/timeFormat.js'
import { notifyTimetableInputsChanged } from '../../services/timetablePreviewInvalidation.js'
import { useBranch } from '../../context/BranchContext.jsx'
import { createRequestGate, resetBranchDraft } from '../../services/branchScopedData.js'
import { numberScheduleBlocks, parsePeriodCount, resizePeriodList } from '../../utils/periodCount.js'
import { buildDaySpecificSlots } from '../../utils/daySpecificSchedule.js'
import { useScrollToForm } from '../../hooks/useScrollToForm.js'
import '../../styles/academic.css'

const WEEKDAYS = [
  { value: 1, label: 'Monday' },
  { value: 2, label: 'Tuesday' },
  { value: 3, label: 'Wednesday' },
  { value: 4, label: 'Thursday' },
  { value: 5, label: 'Friday' },
  { value: 6, label: 'Saturday' },
]

const EMPTY_YEAR = { name: '', regulation: '', start_date: '', end_date: '', is_active: false }
const EMPTY_BRANCH = { code: '', name: '' }
const EMPTY_SECTION = {
  academic_year_id: '', year_of_study: '1', semester_number: '1',
  section_name: '', student_count: '0',
}

function blankTimeParts() {
  return { hour: '', minute: '', meridiem: '' }
}

function blankPeriod(slotOrder) {
  return { slot_order: slotOrder, period_number: slotOrder, start_time: blankTimeParts(), end_time: blankTimeParts(), is_break: false }
}

function setupTimeState(slots) {
  const days = [...new Set(slots.map((slot) => slot.day_of_week))]
  const representativeDay = [...days].sort((left, right) => (
    slots.filter((slot) => slot.day_of_week === right && slot.is_break && slot.is_enabled !== false).length
    - slots.filter((slot) => slot.day_of_week === left && slot.is_break && slot.is_enabled !== false).length
  ))[0]
  const daySlots = slots.filter((slot) => slot.day_of_week === representativeDay)
  const slotOrder = (slot) => Number(slot.slot_order ?? slot.period_number)
  const count = Math.max(1, ...daySlots.map(slotOrder))
  const byOrder = new Map(daySlots.map((slot) => [slotOrder(slot), slot]))
  let restoredMinutes = 0
  const periods = Array.from({ length: count }, (_, index) => {
    const number = index + 1
    const slot = byOrder.get(number)
    if (!slot) return blankPeriod(number)
    const startMinutes = minutesFrom24HourTime(String(slot.start_time).slice(0, 5))
    const endMinutes = minutesFrom24HourTime(String(slot.end_time).slice(0, 5))
    const period = {
          slot_order: number,
          period_number: slot.period_number,
          start_time: to12HourParts(`${String(Math.floor((startMinutes + restoredMinutes) / 60)).padStart(2, '0')}:${String((startMinutes + restoredMinutes) % 60).padStart(2, '0')}`),
          end_time: to12HourParts(`${String(Math.floor((endMinutes + restoredMinutes) / 60)).padStart(2, '0')}:${String((endMinutes + restoredMinutes) % 60).padStart(2, '0')}`),
          is_break: slot.is_break,
        }
    if (slot.is_break && slot.is_enabled === false) restoredMinutes += Math.max(0, endMinutes - startMinutes)
    return period
  })
  const breakEnabledByDay = Object.fromEntries(days.map((day) => [day, Object.fromEntries(
    slots.filter((slot) => slot.day_of_week === day && slot.is_break)
      .map((slot) => [Number(slot.slot_order), slot.is_enabled !== false]),
  )]))
  return { days, periods: numberScheduleBlocks(periods), breakEnabledByDay }
}

function TimePicker({ label, value, onChange }) {
  function update(part, nextValue) {
    onChange({ ...value, [part]: nextValue })
  }

  function navigateOnEnter(event) {
    if (event.key !== 'Enter') return
    event.preventDefault()
    const fields = [...(event.currentTarget.form?.querySelectorAll('[data-time-part]') ?? [])]
    const next = fields[fields.indexOf(event.currentTarget) + 1]
    next?.focus()
  }

  const hourInvalid = value.hour !== '' && (!/^\d+$/.test(value.hour) || Number(value.hour) < 1 || Number(value.hour) > 12)
  const minuteInvalid = value.minute !== '' && (!/^\d+$/.test(value.minute) || Number(value.minute) < 0 || Number(value.minute) > 59)

  return <div className="time-picker" role="group" aria-label={label}>
    <input type="number" inputMode="numeric" min="1" max="12" step="1" data-time-part="hour" aria-label={`${label} hour`} aria-invalid={hourInvalid} placeholder="HH" value={value.hour} onChange={(event) => update('hour', event.target.value)} onKeyDown={navigateOnEnter} />
    <span className="time-picker-colon" aria-hidden="true">:</span>
    <input type="number" inputMode="numeric" min="0" max="59" step="1" data-time-part="minute" aria-label={`${label} minute`} aria-invalid={minuteInvalid} placeholder="MM" value={value.minute} onChange={(event) => update('minute', event.target.value)} onKeyDown={navigateOnEnter} />
    <select data-time-part="meridiem" aria-label={`${label} AM or PM`} value={value.meridiem} onChange={(event) => update('meridiem', event.target.value)} onKeyDown={navigateOnEnter}>
      <option value="">AM/PM</option><option value="AM">AM</option><option value="PM">PM</option>
    </select>
  </div>
}

function AcademicPage() {
  const { selectedBranchId, selectedBranch } = useBranch()
  const requestGate = useRef(createRequestGate())
  const yearFormRef = useRef(null)
  const branchFormRef = useRef(null)
  const sectionFormRef = useRef(null)
  const requestYearFormFocus = useScrollToForm(yearFormRef)
  const requestBranchFormFocus = useScrollToForm(branchFormRef)
  const requestSectionFormFocus = useScrollToForm(sectionFormRef)
  const currentBranchId = useRef(selectedBranchId)
  currentBranchId.current = selectedBranchId
  const [data, setData] = useState({ academicYears: [], branches: [], classSections: [], timeSlots: [] })
  const [isLoading, setIsLoading] = useState(true)
  const [isSaving, setIsSaving] = useState(false)
  const [message, setMessage] = useState(null)
  const [yearForm, setYearForm] = useState(EMPTY_YEAR)
  const [editingYearId, setEditingYearId] = useState(null)
  const [branchForm, setBranchForm] = useState(EMPTY_BRANCH)
  const [editingBranchId, setEditingBranchId] = useState(null)
  const [sectionForm, setSectionForm] = useState(EMPTY_SECTION)
  const [editingSectionId, setEditingSectionId] = useState(null)
  const [workingDays, setWorkingDays] = useState([])
  const [periods, setPeriods] = useState([blankPeriod(1)])
  const [breakEnabledByDay, setBreakEnabledByDay] = useState({})
  const [periodCountInput, setPeriodCountInput] = useState('1')

  const loadData = useCallback(async (showLoading = true) => {
    const currentRequestId = requestGate.current.begin()
    if (showLoading) setIsLoading(true)
    try {
      const result = await getAcademicSetupData(selectedBranchId)
      if (!requestGate.current.isCurrent(currentRequestId)) return false
      setData(result)
      const timeState = setupTimeState(result.timeSlots)
      setWorkingDays(timeState.days)
      setPeriods(timeState.periods)
      setBreakEnabledByDay(timeState.breakEnabledByDay)
      setPeriodCountInput(String(timeState.periods.length))
      return true
    } catch (error) {
      if (!requestGate.current.isCurrent(currentRequestId)) return false
      setData((current) => ({ ...current, classSections: [] }))
      setMessage({ type: 'error', text: error.message })
      return false
    } finally {
      if (requestGate.current.isCurrent(currentRequestId)) setIsLoading(false)
    }
  }, [selectedBranchId])

  useEffect(() => {
    const clearedSectionDraft = resetBranchDraft(EMPTY_SECTION)
    setData((current) => ({ ...current, classSections: [] }))
    setMessage(null)
    setSectionForm(clearedSectionDraft.form)
    setEditingSectionId(clearedSectionDraft.selectedRecordId)
    setYearForm(EMPTY_YEAR)
    setEditingYearId(null)
    setBranchForm(EMPTY_BRANCH)
    setEditingBranchId(null)
    setWorkingDays([])
    setPeriods([blankPeriod(1)])
    setPeriodCountInput('1')
    loadData()
  }, [loadData])

  const perform = async (operation, successText) => {
    const operationBranchId = selectedBranchId
    setIsSaving(true)
    setMessage(null)
    try {
      await operation()
      if (String(currentBranchId.current) !== String(operationBranchId)) return false
      notifyTimetableInputsChanged()
      const refreshed = await loadData(false)
      if (!refreshed) return false
      setMessage({ type: 'success', text: successText })
      return true
    } catch (error) {
      if (String(currentBranchId.current) === String(operationBranchId)) {
        setMessage({ type: 'error', text: error.message })
      }
      return false
    } finally {
      setIsSaving(false)
    }
  }

  const activeYearCount = data.academicYears.filter((year) => year.is_active).length
  const savedBreakCount = data.timeSlots.filter((slot) => slot.is_break === true && slot.is_enabled !== false).length
  const savedTeachingCount = data.timeSlots.filter((slot) => slot.is_break === false).length
  const numberedPeriods = numberScheduleBlocks(periods)
  const yearById = useMemo(() => new Map(data.academicYears.map((year) => [year.id, year])), [data.academicYears])
  const branchById = useMemo(() => new Map(data.branches.map((branch) => [branch.id, branch])), [data.branches])

  async function submitYear(event) {
    event.preventDefault()
    if (yearForm.end_date <= yearForm.start_date) {
      setMessage({ type: 'error', text: 'End date must be after the start date.' })
      return
    }
    const values = {
      ...yearForm,
      name: yearForm.name.trim(),
      regulation: yearForm.regulation.trim() || null,
    }
    const saved = await perform(
      () => saveAcademicYear(values, editingYearId),
      editingYearId ? 'Academic year updated.' : 'Academic year added.',
    )
    if (saved) {
      setYearForm(EMPTY_YEAR)
      setEditingYearId(null)
    }
  }

  async function submitBranch(event) {
    event.preventDefault()
    const values = { code: branchForm.code.trim().toUpperCase(), name: branchForm.name.trim() }
    const saved = await perform(
      () => saveBranch(values, editingBranchId),
      editingBranchId ? 'Branch updated.' : 'Branch added.',
    )
    if (saved) {
      setBranchForm(EMPTY_BRANCH)
      setEditingBranchId(null)
    }
  }

  async function submitSection(event) {
    event.preventDefault()
    const values = {
      academic_year_id: sectionForm.academic_year_id,
      branch_id: selectedBranchId,
      year_of_study: Number(sectionForm.year_of_study),
      semester_number: Number(sectionForm.semester_number),
      section_name: sectionForm.section_name.trim().toUpperCase(),
      student_count: Number(sectionForm.student_count),
    }
    const saved = await perform(
      () => saveClassSection(values, editingSectionId, selectedBranchId),
      editingSectionId ? 'Class section updated.' : 'Class section added.',
    )
    if (saved) {
      setSectionForm(EMPTY_SECTION)
      setEditingSectionId(null)
    }
  }

  function changePeriodCount(nextCount) {
    setPeriods((current) => resizePeriodList(current, nextCount, blankPeriod))
    setPeriodCountInput(String(nextCount))
  }

  function applyPeriodCountInput() {
    const count = parsePeriodCount(periodCountInput)
    if (count === null) {
      setMessage({ type: 'error', text: 'Enter a whole number of time blocks from 1 to 15.' })
      setPeriodCountInput(String(periods.length))
      return
    }
    changePeriodCount(count)
  }

  function updatePeriod(index, changes) {
    setPeriods((current) => current.map((period, periodIndex) => (
      periodIndex === index ? { ...period, ...changes } : period
    )))
  }

  async function submitSchedule(event) {
    event.preventDefault()
    if (workingDays.length === 0) {
      setMessage({ type: 'error', text: 'Select at least one working day.' })
      return
    }
    const requestedCount = parsePeriodCount(periodCountInput)
    if (requestedCount === null) {
      setMessage({ type: 'error', text: 'Enter a whole number of time blocks from 1 to 15.' })
      return
    }
    const draftPeriods = numberScheduleBlocks(resizePeriodList(periods, requestedCount, blankPeriod))
    setPeriods(draftPeriods)
    setPeriodCountInput(String(requestedCount))
    const normalizedPeriods = numberScheduleBlocks(draftPeriods).map((period) => ({
      ...period,
      start_time: from12HourParts(period.start_time),
      end_time: from12HourParts(period.end_time),
    }))
    for (let index = 0; index < normalizedPeriods.length; index += 1) {
      const period = normalizedPeriods[index]
      if (period.start_time === null || period.end_time === null) {
        setMessage({ type: 'error', text: `Choose an hour, minute, and AM/PM for both times in block ${index + 1}.` })
        return
      }
      const startMinutes = minutesFrom24HourTime(period.start_time)
      const endMinutes = minutesFrom24HourTime(period.end_time)
      if (endMinutes <= startMinutes) {
        setMessage({ type: 'error', text: `Block ${index + 1} must end later than it starts.` })
        return
      }
      if (index > 0) {
        const previousStart = minutesFrom24HourTime(normalizedPeriods[index - 1].start_time)
        const previousEnd = minutesFrom24HourTime(normalizedPeriods[index - 1].end_time)
        if (startMinutes <= previousStart) {
          setMessage({ type: 'error', text: `Block ${index + 1} must be in chronological order after block ${index}.` })
          return
        }
        if (startMinutes < previousEnd) {
          setMessage({ type: 'error', text: `Block ${index + 1} overlaps block ${index}. Adjust the start time so it is at or after the previous block ends.` })
          return
        }
      }
    }

    const selectedDays = new Set(workingDays)
    const obsoleteCount = data.timeSlots.filter((slot) => (
      !selectedDays.has(slot.day_of_week) || slot.period_number > draftPeriods.length
    )).length
    if (obsoleteCount > 0 && !window.confirm(
      `Saving this schedule will remove ${obsoleteCount} existing time slot${obsoleteCount === 1 ? '' : 's'} outside the selected days and class count. Continue?`,
    )) return

    await perform(
      () => saveTimeSlots(selectedBranchId, workingDays, buildDaySpecificSlots(workingDays, normalizedPeriods, breakEnabledByDay)),
      'Working days and time blocks saved.',
    )
  }

  function startEditYear(year) {
    setYearForm({
      name: year.name,
      regulation: year.regulation ?? '',
      start_date: year.start_date,
      end_date: year.end_date,
      is_active: year.is_active,
    })
    setEditingYearId(year.id)
    requestYearFormFocus()
  }

  function startEditBranch(branch) {
    setBranchForm({ code: branch.code, name: branch.name })
    setEditingBranchId(branch.id)
    requestBranchFormFocus()
  }

  function startEditSection(section) {
    if (String(section.branch_id) !== String(selectedBranchId)) return
    setSectionForm({
      academic_year_id: section.academic_year_id,
      year_of_study: String(section.year_of_study),
      semester_number: String(section.semester_number),
      section_name: section.section_name,
      student_count: String(section.student_count),
    })
    setEditingSectionId(section.id)
    requestSectionFormFocus()
  }

  if (isLoading) {
    return <main className="academic-page"><p role="status">Loading academic setup…</p></main>
  }

  return (
    <main className="academic-page">
      <div className="page-heading">
        <div>
          <p className="eyebrow">Administration</p>
          <h1>Academic setup</h1>
          <p className="page-subtitle">Manage academic years, branches, class sections, and the weekly schedule.</p>
        </div>
      </div>

      {message && <div className={`setup-message ${message.type}`} role={message.type === 'error' ? 'alert' : 'status'}>{message.text}</div>}

      <section className="setup-card" aria-labelledby="years-title">
        <div className="section-heading">
          <div><h2 id="years-title">Academic years</h2><p>Set date ranges and choose the current active year.</p></div>
          {activeYearCount > 1 && <span className="inline-warning">More than one year is marked active.</span>}
        </div>
        <form ref={yearFormRef} className="setup-form year-form" onSubmit={submitYear}>
          <label>Academic year name<input value={yearForm.name} onChange={(event) => setYearForm({ ...yearForm, name: event.target.value })} placeholder="2026-2027" required /></label>
          <label>Regulation<input list="academic-regulations" value={yearForm.regulation} onChange={(event) => setYearForm({ ...yearForm, regulation: event.target.value })} placeholder="R23 or custom" />
            <datalist id="academic-regulations"><option value="R20" /><option value="R23" /><option value="R25" /></datalist>
          </label>
          <label>Start date<input type="date" value={yearForm.start_date} onChange={(event) => setYearForm({ ...yearForm, start_date: event.target.value })} required /></label>
          <label>End date<input type="date" value={yearForm.end_date} onChange={(event) => setYearForm({ ...yearForm, end_date: event.target.value })} required /></label>
          <label className="checkbox-label"><input type="checkbox" checked={yearForm.is_active} onChange={(event) => setYearForm({ ...yearForm, is_active: event.target.checked })} />Active year</label>
          <div className="form-actions">
            <button className="primary-button" disabled={isSaving}>{editingYearId ? 'Save changes' : 'Add academic year'}</button>
            {editingYearId && <button className="secondary-button" type="button" onClick={() => { setYearForm(EMPTY_YEAR); setEditingYearId(null) }}>Cancel</button>}
          </div>
        </form>
        <div className="table-wrap">
          <table><thead><tr><th>Year</th><th>Regulation</th><th>Dates</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>{data.academicYears.map((year) => <tr key={year.id}>
              <td>{year.name}</td><td>{year.regulation || '—'}</td><td>{year.start_date} – {year.end_date}</td>
              <td><span className={year.is_active ? 'status-pill active' : 'status-pill'}>{year.is_active ? 'Active' : 'Inactive'}</span></td>
              <td className="row-actions"><ActionIconButton action="edit" label={`Edit academic year ${year.name}`} onClick={() => startEditYear(year)} />
                <ActionIconButton action="delete" label={`Delete academic year ${year.name}`} disabled={isSaving} onClick={() => window.confirm(`Delete academic year ${year.name}?`) && perform(() => deleteAcademicYear(year.id), 'Academic year deleted.')} /></td>
            </tr>)}
            {data.academicYears.length === 0 && <tr><td colSpan="5" className="empty-cell">No academic years found.</td></tr>}</tbody>
          </table>
        </div>
      </section>

      <section className="setup-card" aria-labelledby="branches-title">
        <div className="section-heading"><div><h2 id="branches-title">Branches</h2><p>Maintain the branch code and display name.</p></div></div>
        <form ref={branchFormRef} className="setup-form branch-form" onSubmit={submitBranch}>
          <label>Branch code<input value={branchForm.code} maxLength="20" onChange={(event) => setBranchForm({ ...branchForm, code: event.target.value })} placeholder="CSE" required /></label>
          <label>Branch name<input value={branchForm.name} onChange={(event) => setBranchForm({ ...branchForm, name: event.target.value })} placeholder="Computer Science and Engineering" required /></label>
          <div className="form-actions"><button className="primary-button" disabled={isSaving}>{editingBranchId ? 'Save changes' : 'Add branch'}</button>
            {editingBranchId && <button className="secondary-button" type="button" onClick={() => { setBranchForm(EMPTY_BRANCH); setEditingBranchId(null) }}>Cancel</button>}</div>
        </form>
        <div className="table-wrap"><table><thead><tr><th>Code</th><th>Branch name</th><th>Actions</th></tr></thead><tbody>
          {data.branches.map((branch) => <tr key={branch.id}><td><strong>{branch.code}</strong></td><td>{branch.name}</td><td className="row-actions">
            <ActionIconButton action="edit" label={`Edit branch ${branch.code}`} onClick={() => startEditBranch(branch)} />
            <ActionIconButton action="delete" label={`Delete branch ${branch.code}`} disabled={isSaving} onClick={() => window.confirm(`Delete branch ${branch.code}?`) && perform(() => deleteBranch(branch.id), 'Branch deleted.')} />
          </td></tr>)}
          {data.branches.length === 0 && <tr><td colSpan="3" className="empty-cell">No branches found.</td></tr>}
        </tbody></table></div>
      </section>

      <section className="setup-card" aria-labelledby="sections-title">
        <div className="section-heading"><div><h2 id="sections-title">Classes and semesters</h2><p>Assign each section to an academic year, branch, year, and semester.</p></div></div>
        <form ref={sectionFormRef} className="setup-form section-form" onSubmit={submitSection}>
          <label>Academic year<select value={sectionForm.academic_year_id} onChange={(event) => setSectionForm({ ...sectionForm, academic_year_id: event.target.value })} required>
            <option value="">Select year</option>{data.academicYears.map((year) => <option key={year.id} value={year.id}>{year.name}{year.is_active ? ' · Active' : ''}</option>)}
          </select></label>
          <label>Branch<select value={selectedBranchId ?? ''} disabled required>
            <option value="">Select branch</option>{data.branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.code} — {branch.name}</option>)}
          </select></label>
          <label>Year of study<select value={sectionForm.year_of_study} onChange={(event) => setSectionForm({ ...sectionForm, year_of_study: event.target.value })}>{[1, 2, 3, 4].map((year) => <option key={year} value={year}>{year}{year === 1 ? 'st' : year === 2 ? 'nd' : year === 3 ? 'rd' : 'th'} year</option>)}</select></label>
          <label>Semester<select value={sectionForm.semester_number} onChange={(event) => setSectionForm({ ...sectionForm, semester_number: event.target.value })}><option value="1">Semester 1</option><option value="2">Semester 2</option></select></label>
          <label>Section<input value={sectionForm.section_name} maxLength="20" onChange={(event) => setSectionForm({ ...sectionForm, section_name: event.target.value })} placeholder="A" required /></label>
          <label>Student count<input type="number" min="0" step="1" value={sectionForm.student_count} onChange={(event) => setSectionForm({ ...sectionForm, student_count: event.target.value })} required /></label>
          <div className="form-actions"><button className="primary-button" disabled={isSaving || !selectedBranchId || !data.academicYears.length}>{editingSectionId ? 'Save changes' : 'Add section'}</button>
            {editingSectionId && <button className="secondary-button" type="button" onClick={() => { setSectionForm(EMPTY_SECTION); setEditingSectionId(null) }}>Cancel</button>}</div>
        </form>
        <div className="table-wrap"><table><thead><tr><th>Academic year</th><th>Branch</th><th>Class</th><th>Section</th><th>Students</th><th>Actions</th></tr></thead><tbody>
          {data.classSections.map((section) => <tr key={section.id}>
            <td>{yearById.get(section.academic_year_id)?.name ?? 'Unavailable'}</td>
            <td>{branchById.get(section.branch_id)?.code ?? 'Unavailable'}</td>
            <td>{section.year_of_study}{section.year_of_study === 1 ? 'st' : section.year_of_study === 2 ? 'nd' : section.year_of_study === 3 ? 'rd' : 'th'} year · Semester {section.semester_number}</td>
            <td>{section.section_name}</td><td>{section.student_count}</td>
            <td className="row-actions"><ActionIconButton action="edit" label={`Edit section ${section.section_name}`} onClick={() => startEditSection(section)} />
              <ActionIconButton action="delete" label={`Delete section ${section.section_name}`} disabled={isSaving} onClick={() => window.confirm(`Delete section ${section.section_name}?`) && perform(() => deleteClassSection(section.id, selectedBranchId), 'Class section deleted.')} /></td>
          </tr>)}
          {data.classSections.length === 0 && <tr><td colSpan="6" className="empty-cell">No class sections found.</td></tr>}
        </tbody></table></div>
      </section>

      <section className="setup-card" aria-labelledby="schedule-title">
        <div className="section-heading"><div><h2 id="schedule-title">Working days and classes</h2><p>Configure teaching classes and each break independently for every selected day.</p></div></div>
        <form className="setup-form schedule-form" onSubmit={submitSchedule}>
          <fieldset className="day-picker"><legend>Working days</legend><div className="day-options">
            {WEEKDAYS.map((day) => <label className="day-option" key={day.value}><input type="checkbox" checked={workingDays.includes(day.value)} onChange={(event) => setWorkingDays((current) => event.target.checked ? [...current, day.value].sort() : current.filter((value) => value !== day.value))} />{day.label}</label>)}
          </div></fieldset>
          <label className="period-count">Time blocks per day<input type="number" min="1" max="15" step="1" value={periodCountInput} onChange={(event) => setPeriodCountInput(event.target.value)} onBlur={applyPeriodCountInput} required /></label>
          <p className="schedule-help">Configure the same global schedule for every branch: each working day must have exactly seven teaching classes. Break blocks do not count as teaching classes. A disabled break keeps its place and shifts later classes earlier by its duration.</p>
          <div className="table-wrap schedule-table-wrap"><table className="period-table"><thead><tr><th>Block</th><th>Start time</th><th>End time</th><th>Break block</th><th>Break days</th></tr></thead><tbody>
            {numberedPeriods.map((period, index) => <tr key={period.slot_order}>
              <td data-label="Block">{period.is_break ? 'Break' : `Class ${period.period_number}`}</td>
              <td data-label="Start time"><TimePicker label={`${period.is_break ? `Break ${period.slot_order}` : `Class ${period.period_number}`} start time`} value={period.start_time} onChange={(value) => updatePeriod(index, { start_time: value })} /></td>
              <td data-label="End time"><TimePicker label={`${period.is_break ? `Break ${period.slot_order}` : `Class ${period.period_number}`} end time`} value={period.end_time} onChange={(value) => updatePeriod(index, { end_time: value })} /></td>
              <td data-label="Break block"><input aria-label={`Block ${period.slot_order} is a break`} type="checkbox" checked={period.is_break} onChange={(event) => updatePeriod(index, { is_break: event.target.checked })} /></td>
              <td data-label="Break days">{period.is_break ? <div className="day-options break-day-options">{workingDays.map((day) => <label className="day-option" key={day}><input type="checkbox" aria-label={`${WEEKDAYS[day - 1].label} break enabled`} checked={breakEnabledByDay[day]?.[period.slot_order] !== false} onChange={(event) => setBreakEnabledByDay((current) => ({ ...current, [day]: { ...current[day], [period.slot_order]: event.target.checked } }))} />{WEEKDAYS[day - 1].label}</label>)}</div> : <span>—</span>}</td>
            </tr>)}
          </tbody></table></div>
          <div className={data.timeSlots.length ? 'schedule-saved-status has-slots' : 'schedule-saved-status'} role="status">
            <strong>{data.timeSlots.length ? `${data.timeSlots.length} saved time slots` : 'No saved time slots'}</strong>
            <span>{savedTeachingCount} teaching classes · {savedBreakCount} breaks. Counts are loaded from Supabase, not from the form draft.</span>
          </div>
          <div className="schedule-footer"><span>Teaching classes are numbered independently of breaks; day-specific timings are saved for each selected day.</span><button className="primary-button" disabled={isSaving}>{isSaving ? 'Saving…' : 'Save schedule'}</button></div>
        </form>
      </section>
    </main>
  )
}

export default AcademicPage
