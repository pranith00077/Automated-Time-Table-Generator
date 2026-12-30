import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { deleteSubject, getSubjectManagementData, saveSubject, setSubjectActive } from '../../services/subjects.js'
import { notifyTimetableInputsChanged } from '../../services/timetablePreviewInvalidation.js'
import { useBranch } from '../../context/BranchContext.jsx'
import { createRequestGate, resetBranchDraft } from '../../services/branchScopedData.js'
import { useScrollToForm } from '../../hooks/useScrollToForm.js'
import { ActionIconButton } from '../../components/ActionIconButton.jsx'
import { generateSubjectAbbreviation } from '../../utils/subjectAbbreviation.js'
import '../../styles/academic.css'
import '../../styles/subjects.css'

const EMPTY_FORM = {
  subject_code: '',
  subject_name: '',
  abbreviation: '',
  branch_id: '',
  year_of_study: '1',
  semester_number: '1',
  activity_type: 'normal',
  subject_type: 'theory',
  classroom_id: '',
  periods_per_week: '1',
  consecutive_periods: '1',
  is_active: true,
}

function subjectTypeLabel(value) {
  return value === 'lab' ? 'Lab' : value === 'theory' ? 'Theory' : value
}

function activityTypeLabel(value) {
  if (value === 'library') return 'Library'
  if (value === 'no_class') return 'No Class'
  return 'Normal subject'
}

function SubjectsPage() {
  const { selectedBranchId, selectedBranch } = useBranch()
  const requestGate = useRef(createRequestGate())
  const subjectFormRef = useRef(null)
  const requestSubjectFormFocus = useScrollToForm(subjectFormRef)
  const currentBranchId = useRef(selectedBranchId)
  currentBranchId.current = selectedBranchId
  const [subjects, setSubjects] = useState([])
  const [branches, setBranches] = useState([])
  const [classSections, setClassSections] = useState([])
  const [classrooms, setClassrooms] = useState([])
  const [isLoading, setIsLoading] = useState(true)
  const [isSaving, setIsSaving] = useState(false)
  const [message, setMessage] = useState(null)
  const [formOpen, setFormOpen] = useState(false)
  const [editingId, setEditingId] = useState(null)
  const [form, setForm] = useState(EMPTY_FORM)
  const [search, setSearch] = useState('')
  const [yearFilter, setYearFilter] = useState('all')
  const [semesterFilter, setSemesterFilter] = useState('all')
  const [typeFilter, setTypeFilter] = useState('all')

  const loadData = useCallback(async (showLoading = true) => {
    const currentRequestId = requestGate.current.begin()
    if (showLoading) setIsLoading(true)
    try {
      const data = await getSubjectManagementData(selectedBranchId)
      if (!requestGate.current.isCurrent(currentRequestId)) return false
      setSubjects(data.subjects)
      setBranches(data.branches)
      setClassSections(data.classSections)
      setClassrooms(data.classrooms)
      return true
    } catch (error) {
      if (!requestGate.current.isCurrent(currentRequestId)) return false
      setSubjects([])
      setClassSections([])
      setMessage({ type: 'error', text: error.message })
      return false
    } finally {
      if (requestGate.current.isCurrent(currentRequestId)) setIsLoading(false)
    }
  }, [selectedBranchId])

  useEffect(() => {
    const clearedDraft = resetBranchDraft(EMPTY_FORM)
    setSubjects([])
    setClassSections([])
    setMessage(null)
    setForm(clearedDraft.form)
    setEditingId(clearedDraft.selectedRecordId)
    setFormOpen(clearedDraft.isOpen)
    setSearch('')
    setYearFilter('all')
    setSemesterFilter('all')
    setTypeFilter('all')
    loadData()
  }, [loadData])

  const branchById = useMemo(() => new Map(branches.map((branch) => [branch.id, branch])), [branches])
  const classroomById = useMemo(() => new Map(classrooms.map((room) => [room.id, room])), [classrooms])
  const activeCount = subjects.filter((subject) => subject.is_active).length
  const inactiveCount = subjects.length - activeCount
  const visibleSubjects = subjects.filter((subject) => {
    const searchText = `${subject.subject_code} ${subject.subject_name}`.toLowerCase()
    return searchText.includes(search.trim().toLowerCase())
      && String(subject.branch_id) === String(selectedBranchId)
      && (yearFilter === 'all' || Number(subject.year_of_study) === Number(yearFilter))
      && (semesterFilter === 'all' || Number(subject.semester_number) === Number(semesterFilter))
      && (typeFilter === 'all' || (subject.activity_type ?? 'normal') === typeFilter)
  })
  const availableClassrooms = classrooms.filter((room) => (
    room.is_active && String(room.room_type ?? '').toLowerCase() === (form.subject_type === 'lab' ? 'lab' : 'classroom')
  ))
  const formClassrooms = form.activity_type === 'normal' ? availableClassrooms : classrooms.filter((room) => room.is_active)
  const selectedClassroom = classrooms.find((room) => room.id === form.classroom_id)

  async function perform(operation, successText) {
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

  function beginCreate() {
    setForm({ ...EMPTY_FORM, branch_id: selectedBranchId ?? '' })
    setEditingId(null)
    setFormOpen(true)
    setMessage(null)
    requestSubjectFormFocus()
  }

  function beginEdit(subject) {
    if (String(subject.branch_id) !== String(selectedBranchId)) return
    setForm({
      subject_code: subject.subject_code,
      subject_name: subject.subject_name,
      abbreviation: subject.abbreviation || generateSubjectAbbreviation(subject.subject_name, subject.subject_type),
      branch_id: subject.branch_id,
      year_of_study: String(subject.year_of_study),
      semester_number: String(subject.semester_number),
      activity_type: subject.activity_type ?? 'normal',
      subject_type: String(subject.subject_type ?? '').toLowerCase(),
      classroom_id: subject.classroom_id ?? '',
      periods_per_week: String(subject.periods_per_week),
      consecutive_periods: String(subject.consecutive_periods),
      is_active: subject.is_active,
    })
    setEditingId(subject.id)
    setFormOpen(true)
    setMessage(null)
    requestSubjectFormFocus()
  }

  async function submitForm(event) {
    event.preventDefault()
    const periodsPerWeek = Number(form.periods_per_week)
    const consecutivePeriods = Number(form.consecutive_periods)
    if (!Number.isInteger(periodsPerWeek) || periodsPerWeek < 1) {
      setMessage({ type: 'error', text: 'Classes per week must be a positive whole number.' })
      return
    }
    if (!Number.isInteger(consecutivePeriods) || consecutivePeriods < 1) {
      setMessage({ type: 'error', text: 'Consecutive classes must be a positive whole number.' })
      return
    }
    if (consecutivePeriods > periodsPerWeek) {
      setMessage({ type: 'error', text: 'Consecutive classes cannot exceed classes per week.' })
      return
    }

    const values = {
      subject_code: form.subject_code.trim().toUpperCase(),
      subject_name: form.subject_name.trim(),
      abbreviation: form.abbreviation.trim().toUpperCase(),
      branch_id: form.branch_id,
      year_of_study: Number(form.year_of_study),
      semester_number: Number(form.semester_number),
      activity_type: form.activity_type,
      subject_type: form.subject_type,
      classroom_id: form.classroom_id || null,
      periods_per_week: periodsPerWeek,
      consecutive_periods: consecutivePeriods,
      is_active: form.is_active,
    }
    const saved = await perform(
      () => saveSubject(values, editingId, selectedBranchId),
      editingId ? 'Subject updated.' : 'Subject added.',
    )
    if (saved) {
      setForm(EMPTY_FORM)
      setEditingId(null)
      setFormOpen(false)
    }
  }

  async function toggleActive(subject) {
    const nextStatus = !subject.is_active
    await perform(
      () => setSubjectActive(subject.id, nextStatus, selectedBranchId),
      `Subject ${nextStatus ? 'enabled' : 'disabled'}.`,
    )
  }

  async function confirmDelete(subject) {
    if (String(subject.branch_id) !== String(selectedBranchId)) return
    if (!window.confirm(`Delete ${subject.subject_code} — ${subject.subject_name}?`)) return
    await perform(() => deleteSubject(subject.id, selectedBranchId), 'Subject deleted.')
  }

  if (isLoading) {
    return <main className="academic-page"><p role="status">Loading subjects…</p></main>
  }

  return (
    <main className="academic-page subjects-page">
      <div className="page-heading subjects-heading">
        <div>
          <p className="eyebrow">Administration</p>
          <h1>Subject management</h1>
          <p className="page-subtitle">Organize subjects by branch, year, semester, and type.</p>
        </div>
        <button type="button" className="primary-button" onClick={beginCreate} disabled={!selectedBranchId}>Add subject</button>
      </div>

      {message && <div className={`setup-message ${message.type}`} role={message.type === 'error' ? 'alert' : 'status'}>{message.text}</div>}

      <section className="subject-stats" aria-label="Subject summary">
        <article><span>Total subjects</span><strong>{subjects.length}</strong></article>
        <article><span>Active</span><strong>{activeCount}</strong></article>
        <article><span>Inactive</span><strong>{inactiveCount}</strong></article>
      </section>

      {!selectedBranchId && <div className="subject-info" role="status">Select a branch in the admin header before creating a subject.</div>}

      <section className="setup-card subject-coverage" aria-labelledby="subject-coverage-title">
        <div className="section-heading"><div><h2 id="subject-coverage-title">Subject coverage by class section</h2><p>Matching uses the same branch, year of study, and semester as each class section.</p></div>
          <Link className="text-button" to="/academic">Review Academic Setup</Link>
        </div>
        {classSections.length === 0 ? <p className="subject-coverage-empty">No class sections are configured. Add sections in Academic Setup first.</p> : <div className="subject-coverage-grid">
          {classSections.map((section) => {
            const matchingSubjects = subjects.filter((subject) => (
              subject.branch_id === section.branch_id
              && Number(subject.year_of_study) === Number(section.year_of_study)
              && Number(subject.semester_number) === Number(section.semester_number)
            ))
            const activeSubjects = matchingSubjects.filter((subject) => subject.is_active)
            const branch = branchById.get(section.branch_id)
            return <article className="subject-coverage-card" key={section.id}>
              <div className="subject-coverage-title"><div><h3>{section.section_name}</h3><p>{branch ? `${branch.code} · ${branch.name}` : 'Branch unavailable'} · Year {section.year_of_study} · Semester {section.semester_number}</p></div>
                <span className={activeSubjects.length ? 'subject-coverage-count covered' : 'subject-coverage-count missing'}>{activeSubjects.length} active</span>
              </div>
              {activeSubjects.length === 0 && <div className="subject-coverage-warning" role="status">
                No active subjects match this section. Add or edit a subject with branch <strong>{branch?.code ?? section.branch_id}</strong>, year <strong>{section.year_of_study}</strong>, and semester <strong>{section.semester_number}</strong>. Check inactive matches below before enabling an existing subject.
              </div>}
              {matchingSubjects.length ? <ul className="subject-coverage-list">{matchingSubjects.map((subject) => <li key={subject.id}>
                <span><strong>{subject.subject_code}</strong> — {subject.subject_name}<small>{activityTypeLabel(subject.activity_type ?? 'normal')}{(subject.activity_type ?? 'normal') === 'normal' ? ` · ${subjectTypeLabel(String(subject.subject_type ?? '').toLowerCase())}` : ''} · {subject.periods_per_week} classes per week · {subject.consecutive_periods} consecutive</small></span>
                <span className={subject.is_active ? 'status-pill active' : 'status-pill'}>{subject.is_active ? 'Active' : 'Inactive'}</span>
              </li>)}</ul> : <p className="subject-coverage-empty">No subjects match this branch, year, and semester.</p>}
            </article>
          })}
        </div>}
      </section>

      {formOpen && <section className="setup-card" aria-labelledby="subject-form-title">
        <div className="section-heading"><div><h2 id="subject-form-title">{editingId ? 'Edit subject' : 'Add subject'}</h2><p>Enter the subject details for its branch and semester.</p></div></div>
        <form ref={subjectFormRef} className="setup-form subject-form" onSubmit={submitForm}>
          <label>Subject code<input value={form.subject_code} onChange={(event) => setForm({ ...form, subject_code: event.target.value })} required /></label>
          <label>Subject name<input value={form.subject_name} onChange={(event) => setForm({ ...form, subject_name: event.target.value, abbreviation: generateSubjectAbbreviation(event.target.value, form.subject_type) })} required /></label>
          <label>ABBR<input value={form.abbreviation} onChange={(event) => setForm({ ...form, abbreviation: event.target.value.toUpperCase() })} maxLength={24} /><small>Generated from the subject name. You can correct it manually.</small></label>
          <label>Branch<select value={selectedBranchId ?? ''} disabled required>
            <option value="">Select branch</option>{branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.code} — {branch.name}</option>)}
          </select></label>
          <label>Year<select value={form.year_of_study} onChange={(event) => setForm({ ...form, year_of_study: event.target.value })} required>
            {[1, 2, 3, 4].map((year) => <option value={year} key={year}>{year}{year === 1 ? 'st' : year === 2 ? 'nd' : year === 3 ? 'rd' : 'th'} year</option>)}
          </select></label>
          <label>Semester<select value={form.semester_number} onChange={(event) => setForm({ ...form, semester_number: event.target.value })} required>
            <option value="1">Semester 1</option><option value="2">Semester 2</option>
          </select></label>
          <label>Activity type<select value={form.activity_type} onChange={(event) => setForm({ ...form, activity_type: event.target.value })} required>
            <option value="normal">Normal Subject</option><option value="library">Library</option><option value="no_class">No Class</option>
          </select></label>
          {form.activity_type === 'normal' && <label>Subject type<select value={form.subject_type} onChange={(event) => {
            const subjectType = event.target.value
            const currentRoom = classrooms.find((room) => room.id === form.classroom_id)
            const requiredRoomType = subjectType === 'lab' ? 'lab' : 'classroom'
            setForm({ ...form, subject_type: subjectType, abbreviation: generateSubjectAbbreviation(form.subject_name, subjectType), classroom_id: currentRoom?.is_active && String(currentRoom.room_type).toLowerCase() === requiredRoomType ? form.classroom_id : '' })
          }} required>
            <option value="theory">Theory</option><option value="lab">Lab</option>
          </select></label>}
          <label>Classroom override<select value={form.classroom_id} onChange={(event) => setForm({ ...form, classroom_id: event.target.value })}>
            <option value="">{form.activity_type === 'normal' ? 'Inherit section fixed classroom' : 'No classroom required'}</option>
            {selectedClassroom && !formClassrooms.some((room) => room.id === selectedClassroom.id) && <option value={selectedClassroom.id} disabled>{selectedClassroom.room_code} — inactive or wrong room type</option>}
            {formClassrooms.map((room) => <option key={room.id} value={room.id}>{room.room_code} — {room.room_name} · {room.capacity} seats</option>)}
          </select><small>{form.activity_type === 'normal' ? 'Leave blank to inherit the section fixed classroom.' : 'Leave blank to schedule without occupying a classroom.'}</small></label>
          <label>Classes per week<input type="number" min="1" max="32767" step="1" value={form.periods_per_week} onChange={(event) => setForm({ ...form, periods_per_week: event.target.value })} required /></label>
          <label>Consecutive classes<input type="number" min="1" max={form.periods_per_week || 32767} step="1" value={form.consecutive_periods} onChange={(event) => setForm({ ...form, consecutive_periods: event.target.value })} required /></label>
          <label className="checkbox-label subject-active-toggle"><input type="checkbox" checked={form.is_active} onChange={(event) => setForm({ ...form, is_active: event.target.checked })} />Active</label>
          <div className="form-actions"><button className="primary-button" disabled={isSaving}>{isSaving ? 'Saving…' : editingId ? 'Save changes' : 'Add subject'}</button>
            <button className="secondary-button" type="button" onClick={() => { setFormOpen(false); setEditingId(null) }}>Cancel</button></div>
        </form>
      </section>}

      <section className="setup-card" aria-labelledby="subject-list-title">
        <div className="section-heading"><div><h2 id="subject-list-title">Subjects</h2><p>Search and filter subjects by their academic offering.</p></div></div>
        <div className="subject-filters">
          <label className="subject-search">Search<input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Subject code or name" /></label>
          <label>Year<select value={yearFilter} onChange={(event) => setYearFilter(event.target.value)}><option value="all">All years</option>{[1, 2, 3, 4].map((year) => <option key={year} value={year}>{year}{year === 1 ? 'st' : year === 2 ? 'nd' : year === 3 ? 'rd' : 'th'} year</option>)}</select></label>
          <label>Semester<select value={semesterFilter} onChange={(event) => setSemesterFilter(event.target.value)}><option value="all">All semesters</option><option value="1">Semester 1</option><option value="2">Semester 2</option></select></label>
          <label>Activity type<select value={typeFilter} onChange={(event) => setTypeFilter(event.target.value)}><option value="all">All activities</option><option value="normal">Normal subjects</option><option value="library">Library</option><option value="no_class">No Class</option></select></label>
        </div>
        <div className="table-wrap"><table className="subject-table"><thead><tr><th>Code</th><th>Subject name</th><th>ABBR</th><th>Branch</th><th>Year / semester</th><th>Activity type</th><th>Classroom override</th><th>Classes / week</th><th>Consecutive</th><th>Status</th><th>Actions</th></tr></thead><tbody>
          {visibleSubjects.map((subject) => <tr key={subject.id}>
            <td><strong>{subject.subject_code}</strong></td><td>{subject.subject_name}</td><td>{subject.abbreviation || generateSubjectAbbreviation(subject.subject_name, subject.subject_type)}</td>
            <td>{branchById.get(subject.branch_id)?.code ?? 'Unavailable'}</td>
            <td>{subject.year_of_study} / {subject.semester_number}</td><td><span className={(subject.activity_type ?? 'normal') === 'normal' ? 'activity-type-label' : `activity-type-label special-${subject.activity_type}`}>{activityTypeLabel(subject.activity_type ?? 'normal')}{(subject.activity_type ?? 'normal') === 'normal' ? ` · ${subjectTypeLabel(String(subject.subject_type ?? '').toLowerCase())}` : ''}</span></td>
            <td>{subject.classroom_id ? classroomById.get(subject.classroom_id)?.room_code ?? 'Room unavailable' : 'Use section default'}</td>
            <td>{subject.periods_per_week}</td><td>{subject.consecutive_periods}</td>
            <td><span className={subject.is_active ? 'status-pill active' : 'status-pill'}>{subject.is_active ? 'Active' : 'Inactive'}</span></td>
            <td><div className="subject-row-actions">
              <ActionIconButton action="edit" label={`Edit ${subject.subject_code}`} onClick={() => beginEdit(subject)} />
              <ActionIconButton action={subject.is_active ? 'disable' : 'enable'} label={`${subject.is_active ? 'Disable' : 'Enable'} ${subject.subject_code}`} disabled={isSaving} onClick={() => toggleActive(subject)} />
              <ActionIconButton action="delete" label={`Delete ${subject.subject_code}`} disabled={isSaving} onClick={() => confirmDelete(subject)} />
            </div></td>
          </tr>)}
          {visibleSubjects.length === 0 && <tr><td colSpan="11" className="empty-cell">{subjects.length ? 'No subjects match these filters.' : 'No subjects found.'}</td></tr>}
        </tbody></table></div>
      </section>
    </main>
  )
}

export default SubjectsPage
