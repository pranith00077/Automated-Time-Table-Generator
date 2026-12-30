import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { deleteClassroom, getClassrooms, saveClassroom, setClassroomActive } from '../../services/classrooms.js'
import { getClassroomAssignmentData, saveFixedClassroomAssignment } from '../../services/classroomAssignments.js'
import { notifyTimetableInputsChanged } from '../../services/timetablePreviewInvalidation.js'
import { useBranch } from '../../context/BranchContext.jsx'
import { createRequestGate } from '../../services/branchScopedData.js'
import { resetAssignmentView } from '../../services/classroomBranchLogic.js'
import { useScrollToForm } from '../../hooks/useScrollToForm.js'
import { ActionIconButton } from '../../components/ActionIconButton.jsx'
import '../../styles/classrooms.css'

const EMPTY_FORM = { room_code: '', room_name: '', room_type: 'classroom', capacity: '', is_active: true }

function ClassroomsPage() {
  const { selectedBranchId, selectedBranch } = useBranch()
  const assignmentRequestGate = useRef(createRequestGate())
  const assignmentSaveGate = useRef(createRequestGate())
  const classroomFormRef = useRef(null)
  const requestClassroomFormFocus = useScrollToForm(classroomFormRef)
  const currentBranchId = useRef(selectedBranchId)
  currentBranchId.current = selectedBranchId
  const [rooms, setRooms] = useState([])
  const [isLoading, setIsLoading] = useState(true)
  const [isSaving, setIsSaving] = useState(false)
  const [message, setMessage] = useState(null)
  const [search, setSearch] = useState('')
  const [typeFilter, setTypeFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState('all')
  const [formOpen, setFormOpen] = useState(false)
  const [form, setForm] = useState(EMPTY_FORM)
  const [editingId, setEditingId] = useState(null)
  const [assignmentData, setAssignmentData] = useState({ academicYears: [], branches: [], sections: [], classrooms: [] })
  const [assignmentLoading, setAssignmentLoading] = useState(true)
  const [assignmentSaving, setAssignmentSaving] = useState(null)
  const [assignmentMessage, setAssignmentMessage] = useState(null)
  const [assignmentSearch, setAssignmentSearch] = useState('')
  const [yearFilter, setYearFilter] = useState('all')
  const [assignmentStatusFilter, setAssignmentStatusFilter] = useState('all')
  const [assignmentDrafts, setAssignmentDrafts] = useState({})

  const loadRooms = useCallback(async (showLoading = true) => {
    if (showLoading) setIsLoading(true)
    try {
      setRooms(await getClassrooms())
      return true
    } catch (error) {
      setMessage({ type: 'error', text: `Unable to load rooms: ${error.message}` })
      return false
    } finally {
      setIsLoading(false)
    }
  }, [])

  useEffect(() => { loadRooms() }, [loadRooms])

  const loadAssignments = useCallback(async () => {
    const requestId = assignmentRequestGate.current.begin()
    setAssignmentLoading(true)
    try {
      const data = await getClassroomAssignmentData(selectedBranchId)
      if (!assignmentRequestGate.current.isCurrent(requestId)) return
      setAssignmentData(data)
      setAssignmentDrafts(Object.fromEntries(data.sections.map((section) => [section.id, section.fixed_classroom_id ?? ''])))
    } catch (error) {
      if (!assignmentRequestGate.current.isCurrent(requestId)) return
      setAssignmentData((current) => ({ ...current, sections: [] }))
      setAssignmentDrafts({})
      setAssignmentMessage({ type: 'error', text: `Unable to load fixed classroom assignments: ${error.message}` })
    } finally {
      if (assignmentRequestGate.current.isCurrent(requestId)) setAssignmentLoading(false)
    }
  }, [selectedBranchId])

  useEffect(() => {
    const reset = resetAssignmentView()
    assignmentSaveGate.current.begin()
    setAssignmentData((current) => ({ ...current, sections: reset.sections }))
    setAssignmentDrafts(reset.sectionDrafts)
    setAssignmentSearch(reset.search)
    setYearFilter(reset.yearFilter)
    setAssignmentStatusFilter(reset.statusFilter)
    setAssignmentMessage(reset.message)
    setAssignmentSaving(reset.savingSectionId)
    loadAssignments()
  }, [loadAssignments])

  const counts = useMemo(() => ({
    active: rooms.filter((room) => room.is_active).length,
    classrooms: rooms.filter((room) => room.room_type === 'classroom').length,
    labs: rooms.filter((room) => room.room_type === 'lab').length,
  }), [rooms])
  const visibleRooms = useMemo(() => {
    const term = search.trim().toLowerCase()
    return rooms.filter((room) => (
      `${room.room_code} ${room.room_name}`.toLowerCase().includes(term)
      && (typeFilter === 'all' || room.room_type === typeFilter)
      && (statusFilter === 'all' || (statusFilter === 'active' ? room.is_active : !room.is_active))
    ))
  }, [rooms, search, typeFilter, statusFilter])
  const yearById = useMemo(() => new Map(assignmentData.academicYears.map((year) => [year.id, year])), [assignmentData.academicYears])
  const branchById = useMemo(() => new Map(assignmentData.branches.map((branch) => [branch.id, branch])), [assignmentData.branches])
  const roomById = useMemo(() => new Map(assignmentData.classrooms.map((room) => [room.id, room])), [assignmentData.classrooms])
  const visibleAssignments = useMemo(() => {
    const term = assignmentSearch.trim().toLowerCase()
    return assignmentData.sections.filter((section) => {
      const branch = branchById.get(section.branch_id)
      const year = yearById.get(section.academic_year_id)
      const room = roomById.get(section.fixed_classroom_id)
      const assigned = Boolean(section.fixed_classroom_id)
      const searchable = `${year?.name ?? ''} ${branch?.code ?? ''} ${branch?.name ?? ''} ${section.year_of_study} ${section.semester_number} ${section.section_name} ${room?.room_code ?? ''} ${room?.room_name ?? ''}`.toLowerCase()
      return searchable.includes(term)
        && (yearFilter === 'all' || section.academic_year_id === yearFilter)
        && (assignmentStatusFilter === 'all' || (assignmentStatusFilter === 'assigned' ? assigned : !assigned))
    })
  }, [assignmentData.sections, assignmentSearch, branchById, yearById, roomById, yearFilter, assignmentStatusFilter])

  async function saveAssignment(section) {
    const operationBranchId = selectedBranchId
    const requestId = assignmentSaveGate.current.begin()
    const classroomId = assignmentDrafts[section.id]
    if (!classroomId) {
      setAssignmentMessage({ type: 'error', text: 'Select an active classroom before saving this section.' })
      return
    }
    const room = roomById.get(classroomId)
    if (!room?.is_active || room.room_type?.toLowerCase() !== 'classroom') {
      setAssignmentMessage({ type: 'error', text: 'Choose an active classroom. Laboratories cannot be fixed theory rooms.' })
      return
    }
    if (Number(room.capacity) < Number(section.student_count)) {
      setAssignmentMessage({ type: 'error', text: `${room.room_code} seats ${room.capacity}, but ${section.section_name} has ${section.student_count} students.` })
      return
    }
    setAssignmentSaving(section.id)
    setAssignmentMessage(null)
    try {
      await saveFixedClassroomAssignment(section.id, classroomId, operationBranchId)
      if (String(currentBranchId.current) !== String(operationBranchId) || !assignmentSaveGate.current.isCurrent(requestId)) return
      notifyTimetableInputsChanged()
      await loadAssignments()
      if (String(currentBranchId.current) !== String(operationBranchId)) return
      setAssignmentMessage({ type: 'success', text: `${section.section_name} classroom assignment ${section.fixed_classroom_id ? 'updated' : 'saved'}.` })
    } catch (error) {
      if (String(currentBranchId.current) === String(operationBranchId)) setAssignmentMessage({ type: 'error', text: error.message })
    } finally {
      if (assignmentSaveGate.current.isCurrent(requestId)) setAssignmentSaving(null)
    }
  }

  async function perform(operation, successText) {
    setIsSaving(true)
    setMessage(null)
    try {
      await operation()
      notifyTimetableInputsChanged()
      if (await loadRooms(false)) setMessage({ type: 'success', text: successText })
      return true
    } catch (error) {
      setMessage({ type: 'error', text: error.message })
      return false
    } finally {
      setIsSaving(false)
    }
  }

  function startCreate() {
    setForm(EMPTY_FORM)
    setEditingId(null)
    setFormOpen(true)
    setMessage(null)
    requestClassroomFormFocus()
  }

  function startEdit(room) {
    setForm({ room_code: room.room_code, room_name: room.room_name, room_type: room.room_type, capacity: String(room.capacity), is_active: room.is_active })
    setEditingId(room.id)
    setFormOpen(true)
    setMessage(null)
    requestClassroomFormFocus()
  }

  async function submitRoom(event) {
    event.preventDefault()
    const saved = await perform(
      () => saveClassroom({ ...form, room_code: form.room_code.trim(), room_name: form.room_name.trim(), capacity: Number(form.capacity), room_type: form.room_type.toLowerCase() }, editingId),
      editingId ? 'Room details updated.' : 'Room added.',
    )
    if (saved) {
      setForm(EMPTY_FORM)
      setEditingId(null)
      setFormOpen(false)
    }
  }

  async function toggleActive(room) {
    const active = !room.is_active
    await perform(() => setClassroomActive(room.id, active), `${room.room_code} ${active ? 'enabled' : 'disabled'}.`)
  }

  async function confirmDelete(room) {
    if (!window.confirm(`Delete ${room.room_code} — ${room.room_name}? Rooms used by timetable entries cannot be deleted.`)) return
    await perform(() => deleteClassroom(room.id), 'Room deleted.')
  }

  if (isLoading) return <main className="classrooms-page"><p role="status">Loading classroom data…</p></main>

  return <main className="classrooms-page">
    <div className="page-heading classrooms-heading">
      <div><p className="eyebrow">Administration</p><h1>Classroom management</h1><p className="page-subtitle">Manage shared college classrooms and laboratories. Assignments shown for {selectedBranch?.code ?? 'the selected branch'}.</p></div>
      <button type="button" className="primary-button" onClick={startCreate}>Add room</button>
    </div>

    {message && <div className={`setup-message ${message.type}`} role={message.type === 'error' ? 'alert' : 'status'}>{message.text}</div>}

    <section className="classrooms-card" aria-labelledby="fixed-assignment-title">
      <div className="section-heading"><div><h2 id="fixed-assignment-title">Fixed classroom assignment</h2><p>Assign one active theory classroom to each section for its academic year. Students stay in this room for theory classes.</p></div></div>
      {assignmentMessage && <div className={`setup-message ${assignmentMessage.type}`} role={assignmentMessage.type === 'error' ? 'alert' : 'status'}>{assignmentMessage.text}</div>}
      {assignmentLoading ? <p role="status">Loading sections and assignments…</p> : <>
        <div className="classrooms-filters assignment-filters">
          <label className="classrooms-search">Search assignments<input type="search" value={assignmentSearch} onChange={(event) => setAssignmentSearch(event.target.value)} placeholder="Section, branch, year, or room" /></label>
          <label>Academic year<select value={yearFilter} onChange={(event) => setYearFilter(event.target.value)}><option value="all">All years</option>{assignmentData.academicYears.map((year) => <option key={year.id} value={year.id}>{year.name}{year.is_active ? ' · Active' : ''}</option>)}</select></label>
          <label>Assignment status<select value={assignmentStatusFilter} onChange={(event) => setAssignmentStatusFilter(event.target.value)}><option value="all">All sections</option><option value="assigned">Assigned</option><option value="unassigned">Unassigned</option></select></label>
        </div>
        <div className="table-wrap"><table className="classrooms-table assignment-table"><thead><tr><th>Academic year</th><th>Branch</th><th>Year / semester</th><th>Section</th><th>Students</th><th>Assigned classroom</th><th>Status</th><th>Action</th></tr></thead><tbody>
          {visibleAssignments.map((section) => {
            const branch = branchById.get(section.branch_id)
            const year = yearById.get(section.academic_year_id)
            const room = roomById.get(section.fixed_classroom_id)
            const selectedRoom = roomById.get(assignmentDrafts[section.id])
            const hasChanges = (assignmentDrafts[section.id] ?? '') !== (section.fixed_classroom_id ?? '')
            return <tr key={section.id}>
              <td>{year?.name ?? 'Unavailable'}</td><td>{branch ? `${branch.code} — ${branch.name}` : 'Unavailable'}</td>
              <td>{section.year_of_study}{section.year_of_study === 1 ? 'st' : section.year_of_study === 2 ? 'nd' : section.year_of_study === 3 ? 'rd' : 'th'} year · Semester {section.semester_number}</td>
              <td><strong>{section.section_name}</strong></td><td>{section.student_count}</td>
              <td><select aria-label={`Classroom for ${section.section_name}`} value={assignmentDrafts[section.id] ?? ''} onChange={(event) => setAssignmentDrafts((current) => ({ ...current, [section.id]: event.target.value }))}><option value="">Select classroom</option>{assignmentData.classrooms.filter((candidate) => candidate.id === section.fixed_classroom_id || (candidate.is_active && candidate.room_type?.toLowerCase() === 'classroom')).map((candidate) => <option key={candidate.id} value={candidate.id} disabled={!candidate.is_active || candidate.room_type?.toLowerCase() !== 'classroom' || Number(candidate.capacity) < Number(section.student_count)}>{candidate.room_code} — {candidate.room_name} · {candidate.capacity} seats{!candidate.is_active ? ' · inactive' : candidate.room_type?.toLowerCase() !== 'classroom' ? ' · lab' : Number(candidate.capacity) < Number(section.student_count) ? ' · too small' : ''}</option>)}</select>{selectedRoom && (!selectedRoom.is_active || selectedRoom.room_type?.toLowerCase() !== 'classroom' || Number(selectedRoom.capacity) < Number(section.student_count)) && <small className="assignment-room-error">{!selectedRoom.is_active ? 'Room is inactive.' : selectedRoom.room_type?.toLowerCase() !== 'classroom' ? 'A lab cannot be used as a theory room.' : `Capacity ${selectedRoom.capacity} is below ${section.student_count} students.`}</small>}</td>
              <td><span className={section.fixed_classroom_id && room?.is_active && room.room_type?.toLowerCase() === 'classroom' && Number(room.capacity) >= Number(section.student_count) ? 'status-pill active' : 'status-pill'}>{section.fixed_classroom_id ? room ? (room.is_active && room.room_type?.toLowerCase() === 'classroom' && Number(room.capacity) >= Number(section.student_count) ? 'Assigned' : 'Needs review') : 'Room unavailable' : 'Unassigned'}</span></td>
              <td><button className="primary-button assignment-save" type="button" disabled={!hasChanges || assignmentSaving === section.id} onClick={() => saveAssignment(section)}>{assignmentSaving === section.id ? 'Saving…' : section.fixed_classroom_id ? 'Update' : 'Save'}</button></td>
            </tr>
          })}
          {visibleAssignments.length === 0 && <tr><td colSpan="8" className="empty-cell">{assignmentData.sections.length ? 'No sections match your search and filters.' : 'No class sections found. Add sections in Academic Setup first.'}</td></tr>}
        </tbody></table></div>
      </>}
    </section>

    <section className="classrooms-stats" aria-label="Room summary">
      <article className="classrooms-stat"><span>Total rooms</span><strong>{rooms.length}</strong></article>
      <article className="classrooms-stat"><span>Active rooms</span><strong>{counts.active}</strong></article>
      <article className="classrooms-stat"><span>Inactive rooms</span><strong>{rooms.length - counts.active}</strong></article>
      <article className="classrooms-stat"><span>Classrooms</span><strong>{counts.classrooms}</strong></article>
      <article className="classrooms-stat"><span>Laboratories</span><strong>{counts.labs}</strong></article>
    </section>

    {formOpen && <section className="classrooms-card" aria-labelledby="classroom-form-title">
      <div className="section-heading"><div><h2 id="classroom-form-title">{editingId ? 'Edit room' : 'Add room'}</h2><p>Enter the room details used by timetable planning.</p></div></div>
      <form ref={classroomFormRef} className="setup-form classrooms-form" onSubmit={submitRoom}>
        <label>Room code<input value={form.room_code} onChange={(event) => setForm({ ...form, room_code: event.target.value })} required /></label>
        <label>Room name<input value={form.room_name} onChange={(event) => setForm({ ...form, room_name: event.target.value })} required /></label>
        <label>Room type<select value={form.room_type} onChange={(event) => setForm({ ...form, room_type: event.target.value })} required><option value="classroom">Classroom</option><option value="lab">Lab</option></select></label>
        <label>Capacity<input type="number" min="1" step="1" value={form.capacity} onChange={(event) => setForm({ ...form, capacity: event.target.value })} required /></label>
        <label className="classrooms-active-toggle"><input type="checkbox" checked={form.is_active} onChange={(event) => setForm({ ...form, is_active: event.target.checked })} />Active</label>
        <div className="form-actions"><button className="primary-button" disabled={isSaving}>{isSaving ? 'Saving…' : editingId ? 'Save changes' : 'Add room'}</button><button className="secondary-button" type="button" onClick={() => { setFormOpen(false); setEditingId(null) }}>Cancel</button></div>
      </form>
    </section>}

    <section className="classrooms-card" aria-labelledby="classroom-list-title">
      <div className="section-heading"><div><h2 id="classroom-list-title">Rooms</h2><p>Search and filter the rooms available to your institution.</p></div></div>
      <div className="classrooms-filters">
        <label className="classrooms-search">Search rooms<input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Room code or name" /></label>
        <label>Room type<select value={typeFilter} onChange={(event) => setTypeFilter(event.target.value)}><option value="all">All types</option><option value="classroom">Classrooms</option><option value="lab">Labs</option></select></label>
        <label>Status<select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}><option value="all">All statuses</option><option value="active">Active</option><option value="inactive">Inactive</option></select></label>
      </div>
      <div className="table-wrap"><table className="classrooms-table"><thead><tr><th>Room code</th><th>Room name</th><th>Type</th><th>Capacity</th><th>Status</th><th>Actions</th></tr></thead><tbody>
        {visibleRooms.map((room) => <tr key={room.id}>
          <td><strong>{room.room_code}</strong></td><td>{room.room_name}</td><td><span className="room-type-pill">{room.room_type === 'lab' ? 'Lab' : 'Classroom'}</span></td><td>{room.capacity}</td>
          <td><span className={room.is_active ? 'status-pill active' : 'status-pill'}>{room.is_active ? 'Active' : 'Inactive'}</span></td>
          <td><div className="classrooms-row-actions"><ActionIconButton action={room.is_active ? 'disable' : 'enable'} label={`${room.is_active ? 'Disable' : 'Enable'} ${room.room_code}`} disabled={isSaving} onClick={() => toggleActive(room)} /><ActionIconButton action="edit" label={`Edit ${room.room_code}`} disabled={isSaving} onClick={() => startEdit(room)} /><ActionIconButton action="delete" label={`Delete ${room.room_code}`} disabled={isSaving} onClick={() => confirmDelete(room)} /></div></td>
        </tr>)}
        {visibleRooms.length === 0 && <tr><td colSpan="6" className="empty-cell">{rooms.length ? 'No rooms match your search and filters.' : 'No rooms found. Add a classroom or laboratory to get started.'}</td></tr>}
      </tbody></table></div>
    </section>
  </main>
}

export default ClassroomsPage
