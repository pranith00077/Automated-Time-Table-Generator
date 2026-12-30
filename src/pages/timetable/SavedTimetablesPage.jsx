import { useEffect, useMemo, useRef, useState } from 'react'
import { deleteSavedTimetable, getSavedTimetable, getSavedTimetableEditOptions, getSavedTimetables, updateSavedTimetable } from '../../services/timetableApi.js'
import { buildTimetableColumns } from '../../utils/timetableColumns.js'
import { TimetableDayRow } from '../../components/TimetableDayRow.js'
import { OfficialTimetable } from '../../components/OfficialTimetable.jsx'
import { downloadOfficialTimetablePdf } from '../../utils/officialTimetablePdf.js'
import { getTimetableDisplayDetails } from '../../services/timetableDisplayDetails.js'
import { crcScopeKey, getCrcNamesForScopes } from '../../services/crcAssignments.js'
import { TimetableEntryEditor } from '../../components/TimetableEntryEditor.jsx'
import { createSavedTimetableEditDraft, discardSavedTimetableEditDraft, savedTimetableEditPayload, updateSavedTimetableEditDraft } from '../../utils/savedTimetableEditing.js'
import { formatTimetableSlotTiming, withSequentialClassLabels } from '../../utils/timetableDisplayFormatting.js'
import '../../styles/timetable.css'
import { useBranch } from '../../context/BranchContext.jsx'
import { ActionIconButton } from '../../components/ActionIconButton.jsx'
import { useScrollToForm } from '../../hooks/useScrollToForm.js'

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

function SavedTimetablesPage() {
  const { selectedBranchId, selectedBranch } = useBranch()
  const [savedRuns, setSavedRuns] = useState([])
  const [selectedRun, setSelectedRun] = useState(null)
  const [selectedRunBranchId, setSelectedRunBranchId] = useState(null)
  const [detailsRunId, setDetailsRunId] = useState(null)
  const [isLoading, setIsLoading] = useState(true)
  const [viewingRunId, setViewingRunId] = useState(null)
  const [error, setError] = useState('')
  const [listMessage, setListMessage] = useState(null)
  const [runPendingDelete, setRunPendingDelete] = useState(null)
  const [deletingRunId, setDeletingRunId] = useState(null)
  const [isEditing, setIsEditing] = useState(false)
  const [draftEntries, setDraftEntries] = useState([])
  const [editOptions, setEditOptions] = useState(null)
  const [isLoadingEditOptions, setIsLoadingEditOptions] = useState(false)
  const [isSavingChanges, setIsSavingChanges] = useState(false)
  const [editMessage, setEditMessage] = useState(null)
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false)
  const [displayDetails, setDisplayDetails] = useState({ subjects: new Map(), faculty: new Map() })
  const [crcNames, setCrcNames] = useState({})
  const requestVersionRef = useRef(0)
  const listRequestVersionRef = useRef(0)
  const editGridRef = useRef(null)
  const requestEditGridFocus = useScrollToForm(editGridRef)
  const activeBranchIdRef = useRef(selectedBranchId)
  const selectedRunBranchIdRef = useRef(null)
  activeBranchIdRef.current = selectedBranchId

  async function refreshSavedRuns() {
    const requestId = ++listRequestVersionRef.current
    const branchId = selectedBranchId
    setError('')
    if (!branchId) { setSavedRuns([]); setIsLoading(false); return }
    setIsLoading(true)
    try {
      const runs = await getSavedTimetables(branchId)
      if (requestId === listRequestVersionRef.current && String(branchId) === String(selectedBranchId)) setSavedRuns(runs)
    } catch (loadError) {
      if (requestId === listRequestVersionRef.current && String(branchId) === String(selectedBranchId)) setError(loadError.message || 'Saved timetables could not be loaded.')
    } finally {
      if (requestId === listRequestVersionRef.current) setIsLoading(false)
    }
  }

  useEffect(() => {
    requestVersionRef.current += 1
    listRequestVersionRef.current += 1
    setSavedRuns([]); setSelectedRun(null); setSelectedRunBranchId(null); selectedRunBranchIdRef.current = null; setDetailsRunId(null); setViewingRunId(null)
    setIsEditing(false); setDraftEntries([]); setEditOptions(null); setError(''); setEditMessage(null)
    setDisplayDetails({ subjects: new Map(), faculty: new Map() })
    setCrcNames({})
    setListMessage(null); setRunPendingDelete(null); setDeletingRunId(null)
    setIsLoadingEditOptions(false); setIsSavingChanges(false); setIsDownloadingPdf(false)
    refreshSavedRuns()
  }, [selectedBranchId])

  const periods = useMemo(() => selectedRun
    ? buildTimetableColumns(isEditing && editOptions ? editOptions.teaching_slots : selectedRun.teaching_slots, isEditing && editOptions ? editOptions.break_slots : selectedRun.break_slots)
    : [], [selectedRun, isEditing, editOptions])
  const periodHeaders = useMemo(() => withSequentialClassLabels(periods), [periods])

  async function openSavedTimetable(runId) {
    if (deletingRunId) return
    const requestId = ++requestVersionRef.current
    const branchId = selectedBranchId
    setViewingRunId(runId)
    setError('')
    try {
      const run = await getSavedTimetable(runId, branchId)
      let nextDisplayDetails = { subjects: new Map(), faculty: new Map() }
      let nextCrcNames = {}
      try {
        nextDisplayDetails = await getTimetableDisplayDetails(run.entries, branchId)
      } catch (detailsError) {
        if (requestId === requestVersionRef.current && String(branchId) === String(selectedBranchId)) {
          setEditMessage({ type: 'error', text: detailsError.message || 'Subject and faculty contact details could not be loaded.' })
        }
      }
      try {
        const scopedNames = await getCrcNamesForScopes((run.sections ?? []).map((section) => ({
          branch_id: section.branch_id,
          academic_year_id: run.academic_year_id,
          semester_number: section.semester_number,
        })))
        nextCrcNames = Object.fromEntries((run.sections ?? []).map((section) => [
          section.section_id,
          scopedNames[crcScopeKey({ branch_id: section.branch_id, academic_year_id: run.academic_year_id, semester_number: section.semester_number })] || '',
        ]))
      } catch (crcError) {
        if (requestId === requestVersionRef.current && String(branchId) === String(selectedBranchId)) {
          setEditMessage({ type: 'error', text: crcError.message || 'CRC information could not be loaded.' })
        }
      }
      if (requestId === requestVersionRef.current && String(branchId) === String(selectedBranchId)) {
        setSelectedRun(run)
        setDisplayDetails(nextDisplayDetails)
        setCrcNames(nextCrcNames)
        setSelectedRunBranchId(branchId)
        selectedRunBranchIdRef.current = branchId
      }
    } catch (viewError) {
      if (requestId === requestVersionRef.current && String(branchId) === String(selectedBranchId)) setError(viewError.message || 'This saved timetable could not be opened.')
    } finally {
      if (requestId === requestVersionRef.current) setViewingRunId(null)
    }
  }

  async function confirmDeleteSavedTimetable() {
    if (!runPendingDelete || deletingRunId) return
    const run = runPendingDelete
    const branchId = selectedBranchId
    setDeletingRunId(run.id)
    setListMessage(null)
    setError('')
    try {
      await deleteSavedTimetable(run.id)
      if (String(branchId) !== String(activeBranchIdRef.current)) return
      setRunPendingDelete(null)
      setSavedRuns((current) => current.filter((item) => item.id !== run.id))
      if (selectedRun?.id === run.id) {
        requestVersionRef.current += 1
        selectedRunBranchIdRef.current = null
        setSelectedRun(null)
        setSelectedRunBranchId(null)
        setIsEditing(false)
      }
      if (detailsRunId === run.id) setDetailsRunId(null)
      setListMessage({ type: 'success', text: `Timetable version ${run.version_number} deleted.` })
      await refreshSavedRuns()
    } catch (deleteError) {
      if (String(branchId) === String(activeBranchIdRef.current)) {
        setListMessage({ type: 'error', text: deleteError.message || 'This timetable version could not be deleted. Please try again.' })
      }
    } finally {
      setDeletingRunId(null)
    }
  }

  async function beginEditing() {
    if (!selectedRun) return
    const requestId = ++requestVersionRef.current
    const branchId = selectedBranchId
    setIsLoadingEditOptions(true)
    setEditMessage(null)
    try {
      const options = await getSavedTimetableEditOptions(selectedRun.id, branchId)
      if (requestId !== requestVersionRef.current || String(branchId) !== String(selectedBranchId)) return
      setEditOptions(options)
      setDraftEntries(createSavedTimetableEditDraft(options.entries ?? selectedRun.entries))
      setIsEditing(true)
      requestEditGridFocus()
    } catch (editError) {
      if (requestId === requestVersionRef.current && String(branchId) === String(selectedBranchId)) setEditMessage({ type: 'error', text: editError.message || 'Editing options could not be loaded.' })
    } finally {
      if (requestId === requestVersionRef.current) setIsLoadingEditOptions(false)
    }
  }

  function changeDraftEntry(editKey, changes) {
    const current = draftEntries.find((entry) => entry._editKey === editKey)
    if (!current) return
    const candidate = { ...current, ...changes }
    const candidateEnd = candidate.period_number + candidate.period_count - 1
    const conflictsWithDraft = draftEntries.some((other) => {
      if (other._editKey === editKey || other.section_id !== candidate.section_id || other.day_of_week !== candidate.day_of_week) return false
      const otherEnd = other.period_number + other.period_count - 1
      return candidate.period_number <= otherEnd && other.period_number <= candidateEnd
    })
    if (conflictsWithDraft) {
      setEditMessage({ type: 'error', text: 'That placement overlaps another entry in this section. Choose a free class first.' })
      return
    }
    setEditMessage(null)
    setDraftEntries((currentEntries) => updateSavedTimetableEditDraft(currentEntries, editKey, changes))
  }

  function changeSubject(entry, subject) {
    const labAssignment = subject?.subject_type === 'lab'
      ? editOptions.lab_faculty_assignments?.find((item) => item.section_id === entry.section_id && item.subject_id === subject.id)
      : null
    const mappings = editOptions.faculty_subjects.filter((item) => item.subject_id === subject?.id)
    const facultyIds = new Set(mappings.map((item) => item.faculty_id))
    const facultyId = labAssignment?.primary_faculty_id || (facultyIds.has(entry.faculty_id) ? entry.faculty_id : null)
    const section = editOptions.sections.find((item) => item.id === entry.section_id)
    const expectedRoomType = subject?.subject_type === 'lab' ? 'lab' : 'classroom'
    const validRooms = editOptions.classrooms.filter((room) => room.room_type === expectedRoomType && room.capacity >= (section?.student_count ?? 0))
    const preferredRoomId = subject?.classroom_id || section?.fixed_classroom_id || entry.classroom_id
    const classroomId = validRooms.find((room) => room.id === preferredRoomId)?.id ?? null
    const facultyName = labAssignment?.primary_faculty_name || (editOptions.faculty.find((item) => item.id === facultyId)?.full_name ?? null)
    const room = editOptions.classrooms.find((item) => item.id === classroomId)
    changeDraftEntry(entry._editKey, {
      subject_id: subject?.id ?? null,
      subject_code: subject?.subject_code ?? '',
      subject_name: subject?.subject_name ?? '',
      subject_type: subject?.subject_type ?? null,
      faculty_id: facultyId,
      faculty_name: facultyName,
      assistant_faculty: labAssignment?.assistant_faculty ?? [],
      classroom_id: room ? room.id : null,
      room_code: room?.room_code ?? null,
      room_name: room?.room_name ?? null,
    })
  }

  async function saveChanges() {
    if (!selectedRun) return
    const requestId = ++requestVersionRef.current
    const branchId = selectedBranchId
    setIsSavingChanges(true)
    setEditMessage(null)
    try {
      const entries = savedTimetableEditPayload(draftEntries)
      const updatedRun = await updateSavedTimetable(selectedRun.id, branchId, { entries })
      if (requestId !== requestVersionRef.current || String(branchId) !== String(selectedBranchId)) return
      let nextDisplayDetails = { subjects: new Map(), faculty: new Map() }
      try { nextDisplayDetails = await getTimetableDisplayDetails(updatedRun.entries, branchId) } catch { /* the saved schedule still opens without contact details */ }
      if (requestId !== requestVersionRef.current || String(branchId) !== String(selectedBranchId)) return
      setSelectedRun(updatedRun)
      setDisplayDetails(nextDisplayDetails)
      setDraftEntries([])
      setIsEditing(false)
      await refreshSavedRuns()
      if (requestId === requestVersionRef.current && String(branchId) === String(selectedBranchId)) setEditMessage({ type: 'success', text: 'Timetable changes saved.' })
    } catch (saveError) {
      if (requestId === requestVersionRef.current && String(branchId) === String(selectedBranchId)) setEditMessage({ type: 'error', text: saveError.message || 'Timetable changes could not be saved.' })
    } finally {
      if (requestId === requestVersionRef.current) setIsSavingChanges(false)
    }
  }

  function cancelEditing() {
    setDraftEntries(discardSavedTimetableEditDraft())
    setIsEditing(false)
    setEditMessage(null)
  }

  async function downloadPdf() {
    if (!selectedRun || isDownloadingPdf || String(selectedRunBranchId) !== String(selectedBranchId)) return
    setIsDownloadingPdf(true)
    setEditMessage(null)
    try {
      const sectionName = selectedRun.sections[0]?.section_name || 'timetable'
      await downloadOfficialTimetablePdf(document.querySelectorAll('.official-timetable'), `${sectionName}-${selectedRun.academic_year_name}`)
      setEditMessage({ type: 'success', text: 'PDF download started.' })
    } catch (downloadError) {
      setEditMessage({ type: 'error', text: downloadError.message || 'The timetable PDF could not be created.' })
    } finally {
      setIsDownloadingPdf(false)
    }
  }

  return <main className="timetable-page saved-timetables-page">
    <div className="page-heading timetable-heading">
      <div><p className="eyebrow">Saved versions</p><h1>Saved Timetables</h1><p className="page-subtitle">{selectedBranch?.name || 'Selected branch'} saved versions preserve their original names, assignments, times, and breaks.</p></div>
    </div>
    {error && <div className="timetable-message error" role="alert">{error}</div>}

    {selectedRun && String(selectedRunBranchId) === String(selectedBranchId) && <section className="timetable-card" aria-labelledby="saved-timetable-view-title">
      <div className="section-heading">
        <div><h2 id="saved-timetable-view-title">{selectedRun.academic_year_name} · Version {selectedRun.version_number}</h2><p>Saved {new Date(selectedRun.created_at).toLocaleString()} · {selectedRun.sections.length} section(s)</p></div>
        <div className="saved-timetable-edit-actions">
          {isEditing ? <>
            <button className="primary-button" type="button" onClick={saveChanges} disabled={isSavingChanges || isLoadingEditOptions}>{isSavingChanges ? 'Saving changes…' : 'Save Changes'}</button>
            <button className="secondary-button" type="button" onClick={cancelEditing} disabled={isSavingChanges}>Cancel</button>
          </> : <>
            <button className="secondary-button" type="button" onClick={downloadPdf} disabled={isDownloadingPdf}>{isDownloadingPdf ? 'Preparing PDF…' : 'Download PDF'}</button>
            <button className="secondary-button" type="button" onClick={beginEditing} disabled={isLoadingEditOptions}>{isLoadingEditOptions ? 'Loading editor…' : 'Edit Timetable'}</button>
            <button className="secondary-button" type="button" onClick={() => { setSelectedRun(null); setSelectedRunBranchId(null); selectedRunBranchIdRef.current = null }} disabled={isLoadingEditOptions}>Close Timetable</button>
          </>}
        </div>
      </div>
      {editMessage && <p className={`timetable-save-message ${editMessage.type}`} role={editMessage.type === 'error' ? 'alert' : 'status'}>{editMessage.text}</p>}
      <div ref={editGridRef} className="timetable-preview-sections">
        {selectedRun.sections.map((section) => isEditing ? <div className="table-wrap" key={section.section_id}>
          <h3 className="timetable-preview-section-title">{section.section_name} · {section.branch_name} · Year {section.year_of_study} · Semester {section.semester_number}</h3>
          <table className="timetable-preview-grid"><thead><tr><th>Day</th>{periodHeaders.map((slot) => <th key={slot.slot_order ?? slot.period_number} className={slot.is_break ? 'timetable-break-header' : ''}><span>{slot.display_label}</span><small>{formatTimetableSlotTiming(slot)}</small></th>)}</tr></thead>
            <tbody>{DAYS.map((day, dayIndex) => <TimetableDayRow
              key={day}
              day={day}
              dayNumber={dayIndex + 1}
              sectionId={section.section_id}
              entries={isEditing ? draftEntries : selectedRun.entries}
              periods={periods}
              renderEntryContent={isEditing ? (entry) => <TimetableEntryEditor
                entry={entry}
                editOptions={editOptions}
                onSubjectChange={(subject) => changeSubject(entry, subject)}
                onFacultyChange={(facultyId) => {
                  const faculty = editOptions.faculty.find((item) => item.id === facultyId)
                  changeDraftEntry(entry._editKey, { faculty_id: facultyId, faculty_name: faculty?.full_name ?? null })
                }}
                onClassroomChange={(classroomId) => {
                  const room = editOptions.classrooms.find((item) => item.id === classroomId)
                  changeDraftEntry(entry._editKey, { classroom_id: classroomId, room_code: room?.room_code ?? null, room_name: room?.room_name ?? null })
                }}
                onPlacementChange={(day, period) => changeDraftEntry(entry._editKey, { day_of_week: day, period_number: period })}
              /> : null}
        />)}</tbody>
          </table>
        </div> : <OfficialTimetable key={section.section_id} section={section} entries={selectedRun.entries.filter((entry) => entry.section_id === section.section_id)} periods={periods} academicYear={selectedRun.academic_year_name} crcName={crcNames[section.section_id]} subjectDetails={displayDetails.subjects} facultyDetails={displayDetails.faculty} />)}
      </div>
    </section>}

    <section className="timetable-card" aria-labelledby="saved-timetable-list-title">
      <div className="section-heading"><div><h2 id="saved-timetable-list-title">Timetable versions</h2><p>Older versions remain available when a newer version is saved.</p></div>
        <button className="secondary-button" type="button" onClick={refreshSavedRuns} disabled={isLoading}>Refresh</button>
      </div>
      {listMessage && <p className={`timetable-save-message ${listMessage.type}`} role={listMessage.type === 'error' ? 'alert' : 'status'}>{listMessage.text}</p>}
      {isLoading ? <p className="timetable-loading" role="status">Loading saved timetables…</p>
        : savedRuns.length === 0 ? <p className="timetable-empty-note">No saved timetables yet.</p>
          : <div className="table-wrap"><table className="saved-timetable-table"><thead><tr><th>Academic year</th><th>Sections</th><th>Saved</th><th>Version</th><th>Status</th><th>Actions</th></tr></thead><tbody>
            {savedRuns.map((run) => <tr key={run.id}>
              <td>{run.academic_year_name || 'Academic year unavailable'}</td>
              <td>{run.sections.map((section) => `${section.section_name} (${section.branch_name}, Y${section.year_of_study} S${section.semester_number})`).join(' · ')}</td>
              <td>{new Date(run.created_at).toLocaleString()}</td>
              <td>{run.version_number}</td>
              <td>{run.status}</td>
              <td className="saved-timetable-actions">
                <div className="saved-timetable-action-group">
                  <ActionIconButton action="details" label={detailsRunId === run.id ? `Hide details for version ${run.version_number}` : `View details for version ${run.version_number}`} disabled={Boolean(deletingRunId)} aria-expanded={detailsRunId === run.id} onClick={() => setDetailsRunId((current) => current === run.id ? null : run.id)} />
                  <ActionIconButton action="timetable" label={`View timetable version ${run.version_number}`} disabled={viewingRunId === run.id || Boolean(deletingRunId)} onClick={() => openSavedTimetable(run.id)} />
                  <ActionIconButton action="delete" label={`Delete timetable version ${run.version_number}`} disabled={Boolean(deletingRunId) || isLoading} onClick={() => setRunPendingDelete(run)} />
                </div>
              </td>
            </tr>)}
          </tbody></table></div>}
      {detailsRunId && savedRuns.some((run) => run.id === detailsRunId) && <div className="saved-timetable-details">
        {(() => {
          const run = savedRuns.find((item) => item.id === detailsRunId)
          return <><strong>Version {run.version_number} · {run.status}</strong><p>Saved {new Date(run.created_at).toLocaleString()}</p><ul>{run.sections.map((section) => <li key={section.section_id}>{section.section_name} — {section.branch_name}, Year {section.year_of_study}, Semester {section.semester_number}</li>)}</ul></>
        })()}
      </div>}
    </section>
    {runPendingDelete && <div className="saved-timetable-dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !deletingRunId) setRunPendingDelete(null) }}>
      <section className="saved-timetable-confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="delete-saved-timetable-title" aria-describedby="delete-saved-timetable-description">
        <h2 id="delete-saved-timetable-title">Delete timetable version?</h2>
        <p id="delete-saved-timetable-description">Are you sure you want to delete this timetable version?</p>
        <div className="saved-timetable-dialog-actions">
          <button className="secondary-button" type="button" disabled={Boolean(deletingRunId)} onClick={() => setRunPendingDelete(null)}>Cancel</button>
          <button className="saved-timetable-delete-button" type="button" disabled={Boolean(deletingRunId)} onClick={confirmDeleteSavedTimetable}>{deletingRunId ? 'Deleting…' : 'Delete'}</button>
        </div>
      </section>
    </div>}
  </main>
}

export default SavedTimetablesPage
