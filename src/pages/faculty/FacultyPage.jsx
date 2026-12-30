import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ActionIconButton } from '../../components/ActionIconButton.jsx'
import {
  deleteFaculty,
  deleteSectionActivityAssignment,
  getFacultyAvailability,
  getFacultyData,
  saveFaculty,
  saveFacultyBranchEligibility,
  saveFacultyAvailability,
  availabilityMatchesSlot,
  saveSectionActivityAssignment,
  saveCustomSectionActivity,
  deleteCustomSectionActivity,
  saveFacultySubjects,
} from '../../services/faculty.js'
import { crcScopeKey, saveCrcAssignment } from '../../services/crcAssignments.js'
import { SECTION_ACTIVITY_TYPES, isCustomSectionActivity, sectionActivityLabel, sectionActivityTimeOptions, configuredSectionActivitySlots, slotTimeValue } from '../../utils/sectionActivity.js'
import { notifyTimetableInputsChanged } from '../../services/timetablePreviewInvalidation.js'
import { useBranch } from '../../context/BranchContext.jsx'
import { createRequestGate } from '../../services/branchScopedData.js'
import { resetFacultyBranchView } from '../../services/facultyBranchLogic.js'
import { useScrollToForm } from '../../hooks/useScrollToForm.js'
import { LaboratoryFacultyAssignments } from '../../components/LaboratoryFacultyAssignments.jsx'
import { formatTimetableTimeRange } from '../../utils/timetableDisplayFormatting.js'
import '../../styles/faculty.css'

const DAYS = [
  { value: 1, label: 'Monday' },
  { value: 2, label: 'Tuesday' },
  { value: 3, label: 'Wednesday' },
  { value: 4, label: 'Thursday' },
  { value: 5, label: 'Friday' },
  { value: 6, label: 'Saturday' },
]

const EMPTY_FORM = {
  employee_code: '',
  full_name: '',
  email: '',
  phone: '',
  department: '',
  max_weekly_periods: '20',
  is_active: true,
}

const availabilityKey = (day, period) => `${day}:${period}`

function timeRange(slot) {
  return formatTimetableTimeRange(slot)
}

function FacultyPage() {
  const { branches, selectedBranchId, selectedBranch } = useBranch()
  const requestGate = useRef(createRequestGate())
  const availabilityRequestGate = useRef(createRequestGate())
  const facultyFormRef = useRef(null)
  const availabilityPanelRef = useRef(null)
  const subjectPanelRef = useRef(null)
  const eligibilityPanelRef = useRef(null)
  const activityFormRef = useRef(null)
  const requestFacultyFormFocus = useScrollToForm(facultyFormRef)
  const requestAvailabilityPanelFocus = useScrollToForm(availabilityPanelRef)
  const requestSubjectPanelFocus = useScrollToForm(subjectPanelRef)
  const requestEligibilityPanelFocus = useScrollToForm(eligibilityPanelRef)
  const requestActivityFormFocus = useScrollToForm(activityFormRef)
  const currentBranchId = useRef(selectedBranchId)
  currentBranchId.current = selectedBranchId
  const [data, setData] = useState({ faculty: [], otherFaculty: [], unassignedFaculty: [], facultyBranches: [], subjects: [], facultySubjects: [], timeSlots: [], academicYears: [], classSections: [], sectionActivityAssignments: [], crcAssignments: [] })
  const [isLoading, setIsLoading] = useState(true)
  const [isSaving, setIsSaving] = useState(false)
  const [message, setMessage] = useState(null)
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [formOpen, setFormOpen] = useState(false)
  const [form, setForm] = useState(EMPTY_FORM)
  const [crcScope, setCrcScope] = useState({ branch_id: '', academic_year_id: '', semester_number: 1 })
  const [crcEnabled, setCrcEnabled] = useState(false)
  const [editingId, setEditingId] = useState(null)
  const [panelFacultyId, setPanelFacultyId] = useState(null)
  const [panelMode, setPanelMode] = useState(null)
  const [selectedSubjectIds, setSelectedSubjectIds] = useState([])
  const [availabilityDraft, setAvailabilityDraft] = useState({})
  const [isLoadingAvailability, setIsLoadingAvailability] = useState(false)
  const [activityYearId, setActivityYearId] = useState('')
  const [activitySectionId, setActivitySectionId] = useState('')
  const [activityDraft, setActivityDraft] = useState(null)
  const [eligibilityCandidateId, setEligibilityCandidateId] = useState('')

  const loadData = useCallback(async (showLoading = true) => {
    const requestId = requestGate.current.begin()
    if (showLoading) setIsLoading(true)
    try {
      const nextData = await getFacultyData(selectedBranchId)
      if (!requestGate.current.isCurrent(requestId)) return false
      setData(nextData)
      return true
    } catch (error) {
      if (!requestGate.current.isCurrent(requestId)) return false
      setData((current) => ({ ...current, faculty: [], otherFaculty: [], unassignedFaculty: [], subjects: [], facultySubjects: [] }))
      setMessage({ type: 'error', text: error.message })
      return false
    } finally {
      if (requestGate.current.isCurrent(requestId)) setIsLoading(false)
    }
  }, [selectedBranchId])

  useEffect(() => {
    const reset = resetFacultyBranchView()
    availabilityRequestGate.current.begin()
    setData((current) => ({
      ...current,
      faculty: reset.faculty,
      otherFaculty: reset.otherFaculty,
      unassignedFaculty: reset.unassignedFaculty,
      facultyBranches: reset.facultyBranches,
      subjects: reset.subjects,
      facultySubjects: reset.facultySubjects,
      timeSlots: [],
      academicYears: [],
      classSections: [],
      sectionActivityAssignments: [],
      crcAssignments: [],
    }))
    setMessage(reset.message)
    setSearch(reset.search)
    setStatusFilter(reset.statusFilter)
    setForm(reset.form)
    setFormOpen(reset.formOpen)
    setEditingId(reset.editingId)
    setPanelFacultyId(reset.selectedFacultyId)
    setPanelMode(reset.panelMode)
    setSelectedSubjectIds(reset.selectedSubjectIds)
    setAvailabilityDraft(reset.availabilityDraft)
    setIsLoadingAvailability(false)
    setEligibilityCandidateId(reset.eligibilityCandidateId)
    setActivityYearId('')
    setActivitySectionId('')
    setActivityDraft(null)
    loadData()
  }, [loadData])

  const subjectsById = useMemo(() => new Map(data.subjects.map((subject) => [subject.id, subject])), [data.subjects])
  const assignmentsByFaculty = useMemo(() => {
    const grouped = new Map()
    for (const assignment of data.facultySubjects) {
      const current = grouped.get(assignment.faculty_id) ?? []
      current.push(assignment)
      grouped.set(assignment.faculty_id, current)
    }
    return grouped
  }, [data.facultySubjects])

  const workloadByFaculty = useMemo(() => {
    const workload = new Map()
    for (const [facultyId, assignments] of assignmentsByFaculty) {
      const assignedSubjectIds = new Set(assignments.map((assignment) => assignment.subject_id))
      const total = [...assignedSubjectIds].reduce((sum, subjectId) => {
        const subject = subjectsById.get(subjectId)
        return sum + (subject?.is_active && (subject.activity_type ?? 'normal') === 'normal' ? Number(subject.periods_per_week) || 0 : 0)
      }, 0)
      workload.set(facultyId, total)
    }
    return workload
  }, [assignmentsByFaculty, subjectsById])

  const activeFaculty = data.faculty.filter((member) => member.is_active).length
  const inactiveFaculty = data.faculty.length - activeFaculty
  const visibleFaculty = data.faculty.filter((member) => {
    const searchText = `${member.employee_code} ${member.full_name} ${member.email ?? ''} ${member.phone ?? ''} ${member.department ?? ''}`.toLowerCase()
    const matchesSearch = searchText.includes(search.trim().toLowerCase())
    const matchesStatus = statusFilter === 'all' || (statusFilter === 'active' ? member.is_active : !member.is_active)
    return matchesSearch && matchesStatus
  })
  const selectedFaculty = data.faculty.find((member) => member.id === panelFacultyId)
  const assignableSubjects = data.subjects.filter((subject) => (subject.activity_type ?? 'normal') === 'normal' && String(subject.subject_type ?? '').toLowerCase() !== 'lab')
  const assignedRows = selectedFaculty
    ? (assignmentsByFaculty.get(selectedFaculty.id) ?? []).filter((row) => (
        subjectsById.has(row.subject_id) && (subjectsById.get(row.subject_id)?.activity_type ?? 'normal') === 'normal'
        && String(subjectsById.get(row.subject_id)?.subject_type ?? '').toLowerCase() !== 'lab'
      ))
    : []
  const assignedIds = assignedRows.map((row) => row.subject_id)
  const configuredWeekSlots = data.timeSlots.filter((slot) => slot.is_enabled !== false && DAYS.some((day) => day.value === slot.day_of_week))
  const periodNumbers = [...new Set(configuredWeekSlots.filter((slot) => !slot.is_break).map((slot) => slot.period_number))].sort((a, b) => a - b)
  const slotsByKey = new Map(configuredWeekSlots.filter((slot) => !slot.is_break).map((slot) => [availabilityKey(slot.day_of_week, slot.period_number), slot]))
  const activityAcademicYearId = activityYearId || data.academicYears.find((year) => year.is_active)?.id || data.academicYears[0]?.id || ''
  const activitySections = data.classSections.filter((section) => (
    section.academic_year_id === activityAcademicYearId
    && String(section.branch_id) === String(selectedBranchId)
  ))
  const activitySection = activitySections.find((section) => section.id === activitySectionId) ?? activitySections[0]
  const branchScheduleSlots = data.timeSlots.filter((slot) => slot.is_demo === false && DAYS.some((day) => day.value === slot.day_of_week))
  const sectionTimeSlots = branchScheduleSlots.filter((slot) => slot.is_enabled !== false)
  const sectionSlotOrders = [...new Set(sectionTimeSlots.map((slot) => slot.slot_order ?? slot.period_number))].sort((a, b) => a - b)
  let headerClassNumber = 0
  const sectionSlotHeaders = sectionSlotOrders.map((order) => {
    const matchingSlots = sectionTimeSlots.filter((item) => (item.slot_order ?? item.period_number) === order)
    const slot = matchingSlots[0]
    return {
      order,
      label: slot?.is_break ? 'BREAK' : `Class ${++headerClassNumber}`,
      timing: [...new Set(matchingSlots.map((item) => formatTimetableTimeRange(item)).filter(Boolean))].join(' / '),
    }
  })
  const sectionSlotsByOrder = new Map(sectionTimeSlots.map((slot) => [availabilityKey(slot.day_of_week, slot.slot_order ?? slot.period_number), slot]))
  const selectedSectionActivities = data.sectionActivityAssignments
    .filter((assignment) => assignment.section_id === activitySection?.id)
    .map((assignment) => ({ ...assignment, slot: sectionTimeSlots.find((slot) => slot.id === assignment.time_slot_id) }))
  const activityBySlot = new Map(selectedSectionActivities.map((assignment) => [assignment.time_slot_id, assignment]))
  const customActivityTimeOptions = activityDraft
    ? sectionActivityTimeOptions(branchScheduleSlots, activityDraft.day_of_week, activityDraft.start_time)
    : { starts: [], ends: [] }

  function beginActivityCreate() {
    const availableSlot = sectionTimeSlots.find((slot) => !slot.is_break && !activityBySlot.has(slot.id))
    if (!activitySection || !availableSlot) {
      setMessage({ type: 'error', text: activitySection ? 'No unassigned teaching classes are available for this section.' : 'Select a class section first.' })
      return
    }
    setActivityDraft({ id: null, day_of_week: availableSlot.day_of_week, period_number: availableSlot.period_number, slot_order: availableSlot.slot_order ?? availableSlot.period_number, activity_type: 'library', activity_name: '', start_time: '', end_time: '' })
    setMessage(null)
    requestActivityFormFocus()
  }

  function beginActivityEdit(assignment) {
    if (!assignment.slot) return
    if (assignment.custom_activity_id) {
      const group = selectedSectionActivities
        .filter((item) => item.custom_activity_id === assignment.custom_activity_id && item.slot)
        .sort((a, b) => Number(a.slot.slot_order ?? a.slot.period_number) - Number(b.slot.slot_order ?? b.slot.period_number))
      const first = group[0]?.slot
      const last = group.at(-1)?.slot
      if (!first || !last) return
      setActivityDraft({
        id: assignment.custom_activity_id,
        day_of_week: first.day_of_week,
        period_number: first.period_number,
        slot_order: first.slot_order ?? first.period_number,
        activity_type: 'custom',
        activity_name: assignment.custom_activity_name ?? '',
        start_time: slotTimeValue(first.start_time),
        end_time: slotTimeValue(last.end_time),
      })
      setMessage(null)
      requestActivityFormFocus()
      return
    }
    setActivityDraft({ id: assignment.id, day_of_week: assignment.slot.day_of_week, period_number: assignment.slot.period_number, slot_order: assignment.slot.slot_order ?? assignment.slot.period_number, activity_type: assignment.activity_type })
    setMessage(null)
    requestActivityFormFocus()
  }

  async function submitSectionActivity(event) {
    event.preventDefault()
    const operationBranchId = selectedBranchId
    const slot = sectionSlotsByOrder.get(availabilityKey(Number(activityDraft?.day_of_week), Number(activityDraft?.slot_order)))
    if (!activitySection || (!slot && activityDraft?.activity_type !== 'custom')) {
      setMessage({ type: 'error', text: 'Select a configured day and class.' })
      return
    }
    if (activityDraft.activity_type === 'custom'
      && !configuredSectionActivitySlots(branchScheduleSlots, activityDraft.day_of_week, activityDraft.start_time, activityDraft.end_time).length) {
      setMessage({ type: 'error', text: 'Choose a valid time range that matches configured teaching-class boundaries.' })
      return
    }
    setIsSaving(true)
    setMessage(null)
    try {
      if (activityDraft.activity_type === 'custom') {
        await saveCustomSectionActivity({
          section_id: activitySection.id,
          day_of_week: activityDraft.day_of_week,
          activity_name: activityDraft.activity_name,
          start_time: activityDraft.start_time,
          end_time: activityDraft.end_time,
          custom_activity_id: activityDraft.id,
        }, selectedBranchId)
      } else {
        await saveSectionActivityAssignment({
          section_id: activitySection.id,
          time_slot_id: slot.id,
          day_of_week: slot.day_of_week,
          period_number: slot.period_number,
          activity_type: activityDraft.activity_type,
        }, activityDraft.id, slot, selectedBranchId)
      }
      if (String(currentBranchId.current) !== String(operationBranchId)) return
      notifyTimetableInputsChanged()
      await loadData(false)
      setActivityDraft(null)
      setMessage({ type: 'success', text: 'Section activity assignment saved.' })
    } catch (error) {
      if (String(currentBranchId.current) === String(operationBranchId)) setMessage({ type: 'error', text: error.message })
    } finally {
      setIsSaving(false)
    }
  }

  async function removeSectionActivity(assignment) {
    const activityLabel = sectionActivityLabel(assignment.activity_type, assignment.custom_activity_name)
    if (!window.confirm(`Remove ${activityLabel} from this section class?`)) return
    const operationBranchId = selectedBranchId
    setIsSaving(true)
    setMessage(null)
    try {
      if (assignment.custom_activity_id) await deleteCustomSectionActivity(assignment.custom_activity_id, assignment.section_id)
      else await deleteSectionActivityAssignment(assignment.id, selectedBranchId)
      if (String(currentBranchId.current) !== String(operationBranchId)) return
      notifyTimetableInputsChanged()
      await loadData(false)
      if (activityDraft?.id === assignment.id) setActivityDraft(null)
      setMessage({ type: 'success', text: 'Section activity assignment removed.' })
    } catch (error) {
      if (String(currentBranchId.current) === String(operationBranchId)) setMessage({ type: 'error', text: error.message })
    } finally {
      setIsSaving(false)
    }
  }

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
      setMessage({ type: 'success', text: typeof successText === 'function' ? successText() : successText })
      return true
    } catch (error) {
      if (String(currentBranchId.current) === String(operationBranchId)) setMessage({ type: 'error', text: error.message })
      return false
    } finally {
      setIsSaving(false)
    }
  }

  function startCreate() {
    setForm(EMPTY_FORM)
    setCrcScope({
      branch_id: selectedBranchId || '',
      academic_year_id: data.academicYears.find((year) => year.is_active)?.id || data.academicYears[0]?.id || '',
      semester_number: 1,
    })
    setCrcEnabled(false)
    setEditingId(null)
    setFormOpen(true)
    setPanelMode(null)
    setMessage(null)
    requestFacultyFormFocus()
  }

  function startEdit(member) {
    const existingCrc = data.crcAssignments.find((assignment) => assignment.faculty_id === member.id)
    const nextScope = existingCrc ? {
      branch_id: existingCrc.branch_id,
      academic_year_id: existingCrc.academic_year_id,
      semester_number: Number(existingCrc.semester_number),
    } : {
      branch_id: selectedBranchId || '',
      academic_year_id: data.academicYears.find((year) => year.is_active)?.id || data.academicYears[0]?.id || '',
      semester_number: 1,
    }
    setCrcScope(nextScope)
    setCrcEnabled(Boolean(existingCrc))
    setForm({
      employee_code: member.employee_code,
      full_name: member.full_name,
      email: member.email ?? '',
      phone: member.phone ?? '',
      department: member.department ?? '',
      max_weekly_periods: String(member.max_weekly_periods ?? 20),
      is_active: member.is_active,
    })
    setEditingId(member.id)
    setFormOpen(true)
    setPanelMode(null)
    setMessage(null)
    requestFacultyFormFocus()
  }

  async function addFacultyEligibility(event) {
    event.preventDefault()
    if (!eligibilityCandidateId || !selectedBranchId) return
    const added = await perform(
      () => saveFacultyBranchEligibility(eligibilityCandidateId, selectedBranchId, true),
      'Faculty member added to this branch.',
    )
    if (added) setEligibilityCandidateId('')
  }

  async function removeFacultyEligibility(member) {
    const removed = await perform(
      () => saveFacultyBranchEligibility(member.id, selectedBranchId, false),
      `${member.full_name} is no longer eligible for this branch.`,
    )
    if (removed && panelFacultyId === member.id) {
      setPanelFacultyId(null)
      setPanelMode(null)
    }
    if (removed) requestEligibilityPanelFocus()
  }

  async function submitFaculty(event) {
    event.preventDefault()
    const values = {
      employee_code: form.employee_code.trim(),
      full_name: form.full_name.trim(),
      email: form.email.trim() || null,
      phone: form.phone.trim() || null,
      department: form.department.trim() || null,
      max_weekly_periods: Number(form.max_weekly_periods),
      is_active: form.is_active,
    }
    if (!Number.isInteger(values.max_weekly_periods) || values.max_weekly_periods < 0) {
      setMessage({ type: 'error', text: 'Maximum weekly classes must be a non-negative whole number.' })
      return
    }
    if (!crcScope.branch_id || !crcScope.academic_year_id) {
      setMessage({ type: 'error', text: 'Select a branch and academic year for the CRC scope.' })
      return
    }
    const saved = await perform(
      async () => {
        const facultyId = await saveFaculty(values, editingId, selectedBranchId)
        await saveCrcAssignment(facultyId, crcScope, crcEnabled)
      },
      editingId ? 'Faculty details updated.' : 'Faculty member added.',
    )
    if (saved) {
      setForm(EMPTY_FORM)
      setCrcEnabled(false)
      setEditingId(null)
      setFormOpen(false)
    }
  }

  function openSubjects(member) {
    setPanelFacultyId(member.id)
    setPanelMode('subjects')
    setFormOpen(false)
    setSelectedSubjectIds((assignmentsByFaculty.get(member.id) ?? [])
      .filter((row) => subjectsById.has(row.subject_id) && String(subjectsById.get(row.subject_id)?.subject_type ?? '').toLowerCase() !== 'lab')
      .map((row) => row.subject_id))
    setMessage(null)
    requestSubjectPanelFocus()
  }

  async function submitSubjects(event) {
    event.preventDefault()
    if (!selectedFaculty) return
    const saved = await perform(
      () => saveFacultySubjects(selectedFaculty.id, selectedSubjectIds, selectedBranchId),
      'Subject assignments updated.',
    )
    if (saved) setSelectedSubjectIds([...selectedSubjectIds])
  }

  async function removeSubject(subjectId) {
    if (!selectedFaculty) return
    const next = assignedIds.filter((id) => id !== subjectId)
    const saved = await perform(
      () => saveFacultySubjects(selectedFaculty.id, next, selectedBranchId),
      'Subject assignment removed.',
    )
    if (saved) setSelectedSubjectIds(next)
  }

  async function openAvailability(member) {
    const requestId = availabilityRequestGate.current.begin()
    const branchAtStart = selectedBranchId
    setPanelFacultyId(member.id)
    setPanelMode('availability')
    setFormOpen(false)
    setIsLoadingAvailability(true)
    setAvailabilityDraft({})
    setMessage(null)
    try {
      const rows = await getFacultyAvailability(member.id)
      if (!availabilityRequestGate.current.isCurrent(requestId)
        || String(currentBranchId.current) !== String(branchAtStart)) return
      const draft = {}
      for (const slot of configuredWeekSlots) {
        if (!slot.is_break) {
          const key = availabilityKey(slot.day_of_week, slot.period_number)
          draft[key] = availabilityMatchesSlot(slot, rows)
        }
      }
      setAvailabilityDraft(draft)
    } catch (error) {
      if (availabilityRequestGate.current.isCurrent(requestId)
        && String(currentBranchId.current) === String(branchAtStart)) {
        setMessage({ type: 'error', text: error.message })
      }
    } finally {
      if (availabilityRequestGate.current.isCurrent(requestId)) {
        setIsLoadingAvailability(false)
        requestAvailabilityPanelFocus()
      }
    }
  }

  async function submitAvailability(event) {
    event.preventDefault()
    if (!selectedFaculty) return
    const saved = await perform(
      () => saveFacultyAvailability(selectedFaculty.id, configuredWeekSlots, availabilityDraft),
      'Faculty availability saved.',
    )
    if (saved) {
      await openAvailability(selectedFaculty)
      setMessage({ type: 'success', text: 'Faculty availability saved.' })
    }
  }

  async function confirmDelete(member) {
    const assignmentCount = assignmentsByFaculty.get(member.id)?.length ?? 0
    const text = `Remove ${member.full_name} (${member.employee_code})? If historical timetable feedback exists, the faculty record will be deactivated and retained. Otherwise, this removes ${assignmentCount} subject assignment${assignmentCount === 1 ? '' : 's'} and saved availability.`
    if (!window.confirm(text)) return
    let wasDeactivated = false
    const deleted = await perform(async () => {
      const result = await deleteFaculty(member.id)
      wasDeactivated = result.deactivated
    }, () => wasDeactivated
      ? 'Historical feedback was preserved; the faculty record was deactivated.'
      : 'Faculty member deleted.')
    if (deleted && panelFacultyId === member.id) setPanelMode(null)
  }

  if (isLoading) {
    return <main className="faculty-page"><p role="status">Loading faculty data…</p></main>
  }

  return (
    <main className="faculty-page">
      <div className="page-heading faculty-heading">
        <div>
          <p className="eyebrow">Administration</p>
          <h1>Faculty management</h1>
          <p className="page-subtitle">Maintain central faculty records, eligibility, assignments, and weekly availability. Current branch: <strong>{selectedBranch?.code ?? 'None selected'}</strong>.</p>
        </div>
        <button type="button" className="primary-button" onClick={startCreate}>Add faculty</button>
      </div>

      {message && <div className={`setup-message ${message.type}`} role={message.type === 'error' ? 'alert' : 'status'}>{message.text}</div>}

      <section className="faculty-stats" aria-label="Faculty summary">
        <article className="faculty-stat"><span>Total faculty</span><strong>{data.faculty.length}</strong></article>
        <article className="faculty-stat"><span>Active</span><strong>{activeFaculty}</strong></article>
        <article className="faculty-stat"><span>Inactive</span><strong>{inactiveFaculty}</strong></article>
        <article className="faculty-stat"><span>Assigned teaching classes</span><strong>{[...workloadByFaculty.values()].reduce((sum, value) => sum + value, 0)}</strong></article>
      </section>

      {formOpen && <section className="faculty-card" aria-labelledby="faculty-form-title">
        <div className="section-heading"><div><h2 id="faculty-form-title">{editingId ? 'Edit faculty' : 'Add faculty'}</h2><p>Enter the faculty member’s profile and weekly teaching limit.</p></div></div>
        <form ref={facultyFormRef} className="setup-form faculty-form" onSubmit={submitFaculty}>
          <label>Employee ID<input value={form.employee_code} onChange={(event) => setForm({ ...form, employee_code: event.target.value })} required /></label>
          <label>Full name<input value={form.full_name} onChange={(event) => setForm({ ...form, full_name: event.target.value })} required /></label>
          <label>Email <span className="optional-label">optional</span><input type="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} /></label>
          <label>Phone number <span className="optional-label">optional</span><input type="tel" inputMode="tel" maxLength={25} value={form.phone} onChange={(event) => setForm({ ...form, phone: event.target.value })} placeholder="+91 98765 43210" /></label>
          <label>Department <span className="optional-label">optional</span><input value={form.department} onChange={(event) => setForm({ ...form, department: event.target.value })} /></label>
          <label>Maximum weekly classes<input type="number" min="0" step="1" value={form.max_weekly_periods} onChange={(event) => setForm({ ...form, max_weekly_periods: event.target.value })} required /></label>
          <label className="faculty-active-toggle"><input type="checkbox" checked={form.is_active} onChange={(event) => {
            const isActive = event.target.checked
            setForm({ ...form, is_active: isActive })
            if (!isActive) setCrcEnabled(false)
          }} />Active</label>
          <fieldset className="crc-assignment-fields">
            <legend>Class Representative Coordinator</legend>
            <label className="faculty-active-toggle"><input type="checkbox" checked={crcEnabled} disabled={!form.is_active && !crcEnabled} onChange={(event) => setCrcEnabled(event.target.checked)} />Set as CRC</label>
            <label>Branch<select value={crcScope.branch_id} onChange={(event) => {
              const next = { ...crcScope, branch_id: event.target.value }
              setCrcScope(next)
              setCrcEnabled(data.crcAssignments.some((assignment) => assignment.faculty_id === editingId && crcScopeKey(assignment) === crcScopeKey(next)))
            }} required><option value="">Select branch</option>{branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.code} · {branch.name}</option>)}</select></label>
            <label>Academic Year<select value={crcScope.academic_year_id} onChange={(event) => {
              const next = { ...crcScope, academic_year_id: event.target.value }
              setCrcScope(next)
              setCrcEnabled(data.crcAssignments.some((assignment) => assignment.faculty_id === editingId && crcScopeKey(assignment) === crcScopeKey(next)))
            }} required><option value="">Select academic year</option>{data.academicYears.map((year) => <option key={year.id} value={year.id}>{year.name}{year.is_active ? ' · Active' : ''}</option>)}</select></label>
            <label>Semester<select value={crcScope.semester_number} onChange={(event) => {
              const next = { ...crcScope, semester_number: Number(event.target.value) }
              setCrcScope(next)
              setCrcEnabled(data.crcAssignments.some((assignment) => assignment.faculty_id === editingId && crcScopeKey(assignment) === crcScopeKey(next)))
            }}><option value={1}>Semester 1</option><option value={2}>Semester 2</option></select></label>
            <p className="timetable-empty-note">CRC assignments are scoped independently; selecting an occupied scope replaces its current coordinator.</p>
          </fieldset>
          <div className="form-actions"><button className="primary-button" disabled={isSaving}>{isSaving ? 'Saving…' : editingId ? 'Save changes' : 'Add faculty'}</button>
            <button className="secondary-button" type="button" onClick={() => { setFormOpen(false); setEditingId(null) }}>Cancel</button></div>
        </form>
      </section>}

      <section className="faculty-card" aria-labelledby="faculty-list-title">
        <div className="section-heading"><div><h2 id="faculty-list-title">Faculty eligible for {selectedBranch?.code ?? 'selected branch'}</h2><p>Workload shows this branch’s assigned subjects against each faculty limit.</p></div></div>
        <div className="faculty-filters">
          <label className="faculty-search">Search faculty<input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Name, employee ID, email, or department" /></label>
          <label className="faculty-status-filter">Status<select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}><option value="all">All faculty</option><option value="active">Active</option><option value="inactive">Inactive</option></select></label>
        </div>
        <div className="table-wrap"><table className="faculty-table"><thead><tr><th>Employee ID</th><th>Faculty</th><th>Department</th><th>Weekly workload</th><th>Status</th><th>Actions</th></tr></thead><tbody>
          {visibleFaculty.map((member) => {
            const workload = workloadByFaculty.get(member.id) ?? 0
            const percent = member.max_weekly_periods > 0 ? Math.min(100, (workload / member.max_weekly_periods) * 100) : workload ? 100 : 0
            return <tr key={member.id}>
              <td><strong>{member.employee_code}</strong></td>
              <td><div className="faculty-name">{member.full_name}</div><div className="faculty-email">{member.email || 'No email'}</div><div className="faculty-phone">{member.phone || 'No phone number'}</div></td>
              <td>{member.department || '—'}</td>
              <td><div className="workload-label">{workload} / {member.max_weekly_periods ?? 20} classes</div><div className="workload-track"><span style={{ width: `${percent}%` }} /></div></td>
              <td><span className={member.is_active ? 'status-pill active' : 'status-pill'}>{member.is_active ? 'Active' : 'Inactive'}</span></td>
              <td><div className="faculty-row-actions">
                <button type="button" className="faculty-action-button faculty-action-subjects" aria-label={`Subject assignments for ${member.full_name}`} title="Subject assignments" onClick={() => openSubjects(member)}>
                  <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 7v14M12 7C9 4.5 5.5 4 3 5v13c2.5-1 6-.5 9 2M12 7c2.5-2.5 6-3 9-2v13c-3-1-6.5-.5-9 2" /><path d="M6 9c1.5-.3 3-.1 4.5.5M18 9c-1.5-.3-3-.1-4.5.5" /></svg>
                </button>
                <button type="button" className="faculty-action-button faculty-action-availability" aria-label={`Weekly availability for ${member.full_name}`} title="Weekly availability" onClick={() => openAvailability(member)}>
                  <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4" width="14" height="16" rx="2" /><path d="M7 2v4M13 2v4M3 9h14M10 12v3l2 1" /><circle cx="17" cy="17" r="4" /></svg>
                </button>
                <button type="button" className="faculty-action-button faculty-action-edit" aria-label={`Edit ${member.full_name}`} title="Edit faculty" onClick={() => startEdit(member)}>
                  <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z" /></svg>
                </button>
                <button type="button" className="faculty-action-button faculty-action-eligibility" aria-label={`Remove ${member.full_name} from this branch`} title="Remove branch eligibility" disabled={isSaving} onClick={() => removeFacultyEligibility(member)}>
                  <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="6" cy="4" r="2.3" /><circle cx="6" cy="20" r="2.3" /><circle cx="18" cy="7" r="2.3" /><path d="M6 6.3v11.4M18 9.3a9 9 0 0 1-9 9M15.5 17.5h6" /></svg>
                </button>
                <button type="button" className="faculty-action-button faculty-action-delete" aria-label={`Delete ${member.full_name}`} title="Delete faculty record" disabled={isSaving} onClick={() => confirmDelete(member)}>
                  <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v5M14 11v5" /></svg>
                </button>
              </div></td>
            </tr>
          })}
          {visibleFaculty.length === 0 && <tr><td colSpan="6" className="empty-cell">{data.faculty.length ? 'No faculty match your search.' : 'No faculty records found.'}</td></tr>}
        </tbody></table></div>
      </section>

      <section ref={eligibilityPanelRef} className="faculty-card" aria-labelledby="faculty-eligibility-title">
        <div className="section-heading"><div><h2 id="faculty-eligibility-title">Branch eligibility</h2><p>Add an existing central faculty record to {selectedBranch?.code ?? 'the selected branch'}. Eligibility in other branches is kept.</p></div></div>
        <form className="faculty-filters" onSubmit={addFacultyEligibility}>
          <label className="faculty-search">Existing faculty<select value={eligibilityCandidateId} onChange={(event) => setEligibilityCandidateId(event.target.value)} disabled={!selectedBranchId || !data.otherFaculty.length}>
            <option value="">Select faculty member</option>{data.otherFaculty.map((member) => {
              const hasNoEligibility = data.unassignedFaculty.some((unassigned) => unassigned.id === member.id)
              return <option key={member.id} value={member.id}>{member.full_name} ({member.employee_code}){hasNoEligibility ? ' — No branch eligibility' : ' — Eligible in another branch'}</option>
            })}
          </select></label>
          <button type="submit" className="primary-button" disabled={isSaving || !selectedBranchId || !eligibilityCandidateId}>Add eligibility</button>
        </form>
        <div className="faculty-unassigned" role="status">
          <strong>{data.unassignedFaculty.length} faculty with no branch eligibility</strong>
          {data.unassignedFaculty.length
            ? <div className="faculty-unassigned-list">{data.unassignedFaculty.map((member) => <span key={member.id}>
              {member.full_name} ({member.employee_code})
              <ActionIconButton action="edit" label={`Edit central record for ${member.full_name}`} onClick={() => startEdit(member)} />
            </span>)}</div>
            : <span>All central faculty records have at least one branch assignment.</span>}
        </div>
      </section>

      <LaboratoryFacultyAssignments />

      {selectedFaculty && panelMode === 'subjects' && <section ref={subjectPanelRef} className="faculty-card faculty-detail" aria-labelledby="subject-assignment-title">
        <div className="section-heading"><div><p className="eyebrow">{selectedFaculty.employee_code}</p><h2 id="subject-assignment-title">Subject assignments · {selectedFaculty.full_name}</h2><p>Choose active subjects to assign. Uncheck a subject and save to remove it.</p></div>
          <button type="button" className="secondary-button" onClick={() => setPanelMode(null)}>Close</button>
        </div>
        <div className="assigned-subjects"><h3>Currently assigned</h3>
          {assignedRows.length ? <ul>{assignedRows.map((assignment) => {
            const subject = subjectsById.get(assignment.subject_id)
            return <li key={assignment.id}><span>{subject ? `${subject.subject_code} — ${subject.subject_name}` : 'Unavailable subject record'}</span>
              <button type="button" className="text-button danger" disabled={isSaving} onClick={() => removeSubject(assignment.subject_id)}>Remove</button></li>
          })}</ul> : <p className="faculty-muted">No subjects assigned.</p>}
        </div>
        <form onSubmit={submitSubjects}>
          <div className="subject-choice-list">
            {assignableSubjects.map((subject) => {
              const isAssigned = assignedIds.includes(subject.id)
              return <label className="subject-choice" key={subject.id}>
                <input type="checkbox" checked={selectedSubjectIds.includes(subject.id)} disabled={!subject.is_active && !isAssigned}
                  onChange={(event) => setSelectedSubjectIds((current) => event.target.checked
                    ? [...current, subject.id]
                    : current.filter((id) => id !== subject.id))} />
                <span><strong>{subject.subject_code} — {subject.subject_name}</strong>
                  <small>Year {subject.year_of_study}, semester {subject.semester_number} · {subject.subject_type} · {subject.periods_per_week} classes/week{subject.is_active ? '' : ' · inactive'}</small></span>
              </label>
            })}
            {assignableSubjects.length === 0 && <p className="faculty-muted">No normal subjects are available for faculty assignment.</p>}
          </div>
          <div className="faculty-panel-actions"><button className="primary-button" disabled={isSaving}>{isSaving ? 'Saving…' : 'Save assignments'}</button></div>
        </form>
      </section>}

      {selectedFaculty && panelMode === 'availability' && <section ref={availabilityPanelRef} className="faculty-card faculty-detail" aria-labelledby="availability-title">
        <div className="section-heading"><div><p className="eyebrow">{selectedFaculty.employee_code}</p><h2 id="availability-title">Weekly availability · {selectedFaculty.full_name}</h2><p>Checked blocks are available for teaching. Break blocks cannot be selected.</p></div>
          <button type="button" className="secondary-button" onClick={() => setPanelMode(null)}>Close</button>
        </div>
        {isLoadingAvailability ? <p role="status">Loading saved availability…</p> : configuredWeekSlots.length === 0 ? <p className="faculty-muted">No Monday–Saturday time slots are configured. Add working days and classes in Academic Setup first.</p> : <form onSubmit={submitAvailability}>
          <div className="table-wrap"><table className="availability-table"><thead><tr><th>Day</th>{periodNumbers.map((number) => <th key={number}>Class {number}</th>)}</tr></thead><tbody>
            {DAYS.map((day) => <tr key={day.value}><th scope="row">{day.label}</th>{periodNumbers.map((period) => {
              const key = availabilityKey(day.value, period)
              const slot = slotsByKey.get(key)
              if (!slot) return <td key={key} className="availability-empty">—</td>
              if (slot.is_break) return <td key={key}><span className="break-label" title={timeRange(slot)}>Break</span></td>
              return <td key={key} title={timeRange(slot)}><label className="availability-cell"><input type="checkbox" checked={Boolean(availabilityDraft[key])}
                onChange={(event) => setAvailabilityDraft((current) => ({ ...current, [key]: event.target.checked }))} /><span>{availabilityDraft[key] ? 'Available' : 'Unavailable'}</span></label></td>
            })}</tr>)}
          </tbody></table></div>
          <div className="faculty-panel-actions"><button className="primary-button" disabled={isSaving}>{isSaving ? 'Saving…' : 'Save availability'}</button></div>
        </form>}
        <div className="section-activities-panel" aria-labelledby="section-activities-title">
          <div className="section-heading"><div><h3 id="section-activities-title">Section Activities</h3><p>Assign fixed Library or No Class blocks to a section. These assignments are independent of faculty availability.</p></div>
            <button type="button" className="primary-button" onClick={beginActivityCreate} disabled={isSaving || !activitySections.length}>Add activity</button>
          </div>
          <div className="section-activity-filters">
            <label>Academic year<select value={activityAcademicYearId} onChange={(event) => {
              const nextYear = event.target.value
              setActivityYearId(nextYear)
              setActivitySectionId(data.classSections.find((section) => section.academic_year_id === nextYear)?.id ?? '')
              setActivityDraft(null)
            }}>
              <option value="">Select academic year</option>{data.academicYears.map((year) => <option key={year.id} value={year.id}>{year.name}{year.is_active ? ' · Active' : ''}</option>)}
            </select></label>
            <label>Class section<select value={activitySection?.id ?? ''} onChange={(event) => { setActivitySectionId(event.target.value); setActivityDraft(null) }} disabled={!activitySections.length}>
              <option value="">Select class section</option>{activitySections.map((section) => <option key={section.id} value={section.id}>{section.section_name} · Year {section.year_of_study}, semester {section.semester_number}</option>)}
            </select></label>
          </div>
          {!data.academicYears.length && <p className="faculty-muted">No academic years are configured.</p>}
          {activityAcademicYearId && !activitySections.length && <p className="faculty-muted">No class sections are configured for this academic year.</p>}
          {activitySections.length > 0 && !sectionTimeSlots.length && <p className="faculty-muted">No regular time slots are configured. Save the weekly schedule in Academic Setup first.</p>}
          {activitySections.length > 0 && sectionTimeSlots.length > 0 && <div className="table-wrap section-activity-grid-wrap">
            <table className="availability-table section-activity-grid"><thead><tr><th>Day</th>{sectionSlotHeaders.map(({ order, label, timing }) => <th key={order}><span>{label}</span><small>{timing}</small></th>)}</tr></thead>
              <tbody>{DAYS.map((day) => <tr key={day.value}><th scope="row">{day.label}</th>{sectionSlotOrders.map((order) => {
                const key = availabilityKey(day.value, order)
                const slot = sectionSlotsByOrder.get(key)
                const assignment = slot ? activityBySlot.get(slot.id) : null
                if (!slot) return <td key={key} className="availability-empty">—</td>
                if (slot.is_break) return <td key={key}><span className="break-label" title={timeRange(slot)}>Break</span></td>
                if (!assignment) return <td key={key} className="section-activity-empty">—</td>
                return <td key={key} className={`section-activity-cell ${isCustomSectionActivity(assignment) ? 'custom' : assignment.activity_type}`}>
                  <strong>{sectionActivityLabel(assignment.activity_type, assignment.custom_activity_name)}</strong>
                  <div className="row-actions"><ActionIconButton action="edit" label={`Edit ${sectionActivityLabel(assignment.activity_type, assignment.custom_activity_name)} activity`} onClick={() => beginActivityEdit(assignment)} /><button type="button" className="text-button danger" disabled={isSaving} onClick={() => removeSectionActivity(assignment)}>Remove</button></div>
                </td>
              })}</tr>)}</tbody>
            </table>
          </div>}
          {activityDraft && <form ref={activityFormRef} className="setup-form section-activity-form" onSubmit={submitSectionActivity}>
            <label>Day<select value={activityDraft.day_of_week} onChange={(event) => {
              const day = Number(event.target.value)
              const firstSlot = sectionTimeSlots.find((slot) => slot.day_of_week === day && !slot.is_break)
              setActivityDraft((current) => ({ ...current, day_of_week: day, period_number: firstSlot?.period_number ?? '', slot_order: firstSlot?.slot_order ?? firstSlot?.period_number ?? '', ...(current.activity_type === 'custom' ? { start_time: slotTimeValue(firstSlot?.start_time), end_time: slotTimeValue(firstSlot?.end_time) } : {}) }))
            }} required>
              {DAYS.filter((day) => sectionTimeSlots.some((slot) => slot.day_of_week === day.value && !slot.is_break)).map((day) => <option key={day.value} value={day.value}>{day.label}</option>)}
            </select></label>
            {activityDraft.activity_type !== 'custom' && <label>Class<select value={activityDraft.slot_order} onChange={(event) => {
              const slot = sectionTimeSlots.find((item) => item.day_of_week === Number(activityDraft.day_of_week) && String(item.slot_order ?? item.period_number) === event.target.value)
              setActivityDraft((current) => ({ ...current, slot_order: Number(event.target.value), period_number: slot?.period_number ?? '' }))
            }} required>
              {sectionTimeSlots.filter((slot) => slot.day_of_week === Number(activityDraft.day_of_week)).map((slot) => {
                const occupied = activityBySlot.get(slot.id)
                const disabled = slot.is_break || (occupied && occupied.id !== activityDraft.id)
                return <option key={slot.id} value={slot.slot_order ?? slot.period_number} disabled={disabled}>{slot.is_break ? 'Break' : `Class ${slot.period_number}`} · {timeRange(slot)}{occupied && occupied.id !== activityDraft.id ? ' · Already assigned' : ''}</option>
              })}
            </select></label>}
            <label>Activity type<select value={activityDraft.activity_type} onChange={(event) => {
              const activityType = event.target.value
              setActivityDraft((current) => {
                if (activityType !== 'custom') return { ...current, activity_type: activityType }
                const daySlots = sectionTimeSlots.filter((item) => item.day_of_week === Number(current.day_of_week) && !item.is_break)
                  .sort((a, b) => Number(a.slot_order ?? a.period_number) - Number(b.slot_order ?? b.period_number))
                const selectedSlot = daySlots.find((item) => String(item.slot_order ?? item.period_number) === String(current.slot_order)) || daySlots[0]
                return { ...current, activity_type: 'custom', activity_name: current.activity_name || '', start_time: slotTimeValue(selectedSlot?.start_time), end_time: slotTimeValue(selectedSlot?.end_time) }
              })
            }} required>
              {SECTION_ACTIVITY_TYPES.map((activity) => <option key={activity.value} value={activity.value}>{activity.label}</option>)}
              <option value="custom">Custom Activity</option>
            </select></label>
            {activityDraft.activity_type === 'custom' && <>
              <label>Activity name<input value={activityDraft.activity_name} maxLength={80} onChange={(event) => setActivityDraft((current) => ({ ...current, activity_name: event.target.value }))} required /></label>
              <label>Start time<select value={activityDraft.start_time} onChange={(event) => {
                const startTime = event.target.value
                const validEnds = sectionActivityTimeOptions(branchScheduleSlots, activityDraft.day_of_week, startTime).ends
                setActivityDraft((current) => ({ ...current, start_time: startTime, end_time: validEnds.includes(current.end_time) ? current.end_time : (validEnds[0] || '') }))
              }} required><option value="">Select start time</option>{sectionActivityTimeOptions(branchScheduleSlots, activityDraft.day_of_week).starts.map((time) => <option key={time} value={time}>{time}</option>)}</select></label>
              <label>End time<select value={activityDraft.end_time} onChange={(event) => setActivityDraft((current) => ({ ...current, end_time: event.target.value }))} required><option value="">Select end time</option>{customActivityTimeOptions.ends.map((time) => <option key={time} value={time}>{time}</option>)}</select></label>
            </>}
            <div className="form-actions"><button className="primary-button" disabled={isSaving || !activityDraft.period_number || (activityDraft.activity_type === 'custom' && (!activityDraft.activity_name?.trim() || !activityDraft.start_time || !activityDraft.end_time))}>{isSaving ? 'Saving…' : activityDraft.id ? 'Save changes' : 'Add activity'}</button>
              <button type="button" className="secondary-button" onClick={() => setActivityDraft(null)}>Cancel</button></div>
          </form>}
        </div>
      </section>}
    </main>
  )
}

export default FacultyPage
