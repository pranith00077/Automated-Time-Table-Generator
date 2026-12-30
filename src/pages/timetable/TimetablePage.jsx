import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { sectionActivityLabel } from '../../utils/sectionActivity.js'
import { generateTimetablePreview, saveTimetable, submitAdministratorTimetableFeedback, validateTimetable } from '../../services/timetableApi.js'
import { getTimetableSetupOptions } from '../../services/timetableSetup.js'
import { subscribeToTimetableInputChanges } from '../../services/timetablePreviewInvalidation.js'
import { OfficialTimetable } from '../../components/OfficialTimetable.jsx'
import { downloadOfficialTimetablePdf } from '../../utils/officialTimetablePdf.js'
import { getTimetableDisplayDetails } from '../../services/timetableDisplayDetails.js'
import { crcScopeKey, getCrcNamesForScopes } from '../../services/crcAssignments.js'
import { buildTimetableColumns } from '../../utils/timetableColumns.js'
import { getTimetableGenerationSeconds, getTimetableQualityDisplay } from '../../utils/timetableGenerationDisplay.js'
import { formatTimetableSectionLabel } from '../../utils/timetableSectionLabel.js'
import { useBranch } from '../../context/BranchContext.jsx'
import { useAuth } from '../../context/AuthContext.jsx'
import {
  canSubmitAdministratorFeedback,
  createTimetableFeedbackPayload,
  getTimetableFeedbackErrorMessage,
  getTimetableFeedbackKey,
  TIMETABLE_FEEDBACK_CATEGORIES,
} from '../../utils/timetableFeedback.js'
import '../../styles/timetable.css'

function issueCategory(issue) {
  if (issue.code === 'subject_without_active_faculty') return 'Missing faculty assignments'
  if (issue.code.includes('availability')) return 'Faculty availability problems'
  if (issue.code.includes('faculty_')) return 'Faculty assignments and workload'
  if (issue.code.includes('subject_period') || issue.code === 'invalid_subject_type') return 'Subject class requirement problems'
  if (issue.code.includes('classroom') || issue.code.includes('lab') || issue.code.includes('capacity')) return 'Classroom capacity or room-type problems'
  if (issue.code.includes('time_slot') || issue.code.includes('teaching_slots') || issue.code.includes('weekly_demand')) return 'Time-slot and break problems'
  if (issue.code.includes('section') || issue.code.includes('academic_year') || issue.code.includes('active_subject')) return 'Section and academic setup problems'
  return 'Other blocking issues'
}

function issueList(issues, emptyText) {
  if (!issues.length) return <p className="timetable-empty-note">{emptyText}</p>
  return <ul className="timetable-issue-list">
    {issues.map((issue, index) => <li key={`${issue.code}-${issue.section_id ?? ''}-${issue.subject_id ?? ''}-${issue.faculty_id ?? ''}-${index}`}>
      <span className="timetable-issue-code">{issueCategory(issue)}</span>
      <p>{issue.message}</p>
    </li>)}
  </ul>
}

function generationDiagnostics(diagnostics) {
  if (!diagnostics) return null
  return <section className="timetable-diagnostics" aria-label="Generation diagnostics">
    <h3>Generation diagnostics</h3>
    {diagnostics.solver_conflict_categories.length > 0 && <div className="timetable-diagnostic-core">
      <strong>CP-SAT conflicting constraint groups</strong>
      <p>{diagnostics.solver_conflict_categories.join(' · ')}</p>
    </div>}
    {diagnostics.conflicting_session_blocks.length > 0 && <>
      <h4>Required session blocks in the sufficient core</h4>
      <div className="table-wrap"><table className="timetable-diagnostic-table"><thead><tr><th>Section / subject</th><th>Block</th><th>Classes</th><th>Candidate placements</th><th>Candidate starts</th><th>Candidate faculty IDs</th></tr></thead><tbody>
        {diagnostics.conflicting_session_blocks.map((block) => <tr key={`${block.section_id}-${block.subject_id}-${block.block_index}`}><td>{block.section_name} · {block.subject_code}</td><td>{block.block_index}</td><td>{block.required_period_count}</td><td>{block.candidate_placement_count}</td><td>{block.candidate_starts.join(' · ') || 'None'}</td><td>{block.candidate_faculty_ids.join(', ') || 'None'}</td></tr>)}
      </tbody></table></div>
    </>}
    {diagnostics.session_pair_conflicts.length > 0 && <>
      <h4>Pairwise session placement analysis</h4>
      <div className="table-wrap"><table className="timetable-diagnostic-table"><thead><tr><th>Session blocks</th><th>Candidate pairs</th><th>Compatible pairs</th><th>Conflicting pairs</th><th>Conflict types</th></tr></thead><tbody>
        {diagnostics.session_pair_conflicts.map((pair, index) => <tr key={`${pair.first_subject_code}-${pair.first_block_index}-${pair.second_subject_code}-${pair.second_block_index}-${index}`}>
          <td>{pair.first_section_name} · {pair.first_subject_code} block {pair.first_block_index} ↔ {pair.second_section_name} · {pair.second_subject_code} block {pair.second_block_index}{pair.conflict_examples.map((example, exampleIndex) => <small key={exampleIndex}>{example}</small>)}</td>
          <td>{pair.candidate_pair_count}</td><td className={pair.forced_pairwise_conflict ? 'diagnostic-error' : ''}>{pair.compatible_pair_count}{pair.forced_pairwise_conflict ? ' · no compatible pair' : ''}</td><td>{pair.conflict_pair_count}</td><td>{pair.conflict_categories.join(', ') || 'None'}</td>
        </tr>)}
      </tbody></table></div>
    </>}
    <h4>Session candidates after saved-timetable checks</h4>
    <div className="table-wrap"><table className="timetable-diagnostic-table"><thead><tr><th>Section / subject</th><th>Block</th><th>Initial candidates</th><th>After saved-resource checks</th><th>Candidate starts</th><th>Saved conflicts</th></tr></thead><tbody>
      {diagnostics.session_blocks.map((block) => <tr key={`candidates-${block.section_id}-${block.subject_id}-${block.block_index}`}><td>{block.section_name} · {block.subject_code}</td><td>{block.block_index}</td><td>{block.candidate_placement_count}</td><td>{block.candidate_count_after_saved_conflicts ?? 'Not reached'}</td><td>{block.candidate_starts.join(' · ') || 'None'}</td><td>{block.saved_cross_branch_conflicts.join(' · ') || 'None'}</td></tr>)}
    </tbody></table></div>
    <h4>Section classes</h4>
    <div className="table-wrap"><table className="timetable-diagnostic-table"><thead><tr><th>Section</th><th>Required</th><th>Available teaching classes</th><th>Available minus required</th></tr></thead><tbody>
      {diagnostics.section_periods.map((section) => <tr key={section.section_id}><td>{section.section_name}</td><td>{section.required_periods}</td><td>{section.available_periods}</td><td className={section.unused_periods_before_conflicts < 0 ? 'diagnostic-error' : ''}>{section.unused_periods_before_conflicts}</td></tr>)}
    </tbody></table></div>
    <h4>Subject placement inputs</h4>
    <div className="table-wrap"><table className="timetable-diagnostic-table"><thead><tr><th>Section / subject</th><th>Weekly / consecutive</th><th>Eligible faculty</th><th>Resolved classroom</th><th>Candidate placements by block</th></tr></thead><tbody>
      {diagnostics.subjects.map((subject) => <tr key={`${subject.section_id}-${subject.subject_id}`}>
        <td>{subject.section_name} · {subject.subject_code || subject.subject_name} ({subject.subject_type})</td>
        <td>{subject.required_periods} / {subject.consecutive_periods}</td>
        <td>{subject.eligible_faculty.length ? subject.eligible_faculty.join(', ') : <span className="diagnostic-error">None</span>}{subject.duplicate_faculty_mapping_count > 0 && <small className="diagnostic-error">{subject.duplicate_faculty_mapping_count} duplicate faculty mapping(s)</small>}</td>
        <td>{subject.resolved_classroom_code || 'None'}{subject.classroom_problem && <small className="diagnostic-error">{subject.classroom_problem}</small>}</td>
        <td>{subject.candidate_placements_per_block.length ? subject.candidate_placements_per_block.map((count, index) => <span key={index}>{index > 0 ? ' · ' : ''}Block {index + 1}: {count}{subject.candidate_starts_per_block?.[index]?.length > 0 && <small>{subject.candidate_starts_per_block[index].join(' · ')}</small>}</span>) : 'None'}{subject.subject_type === 'lab' && <small>{subject.consecutive_lab_starts} consecutive start(s) in teaching slots before faculty, room, and fixed-activity filters</small>}</td>
      </tr>)}
    </tbody></table></div>
    <h4>Faculty workload and availability</h4>
    {diagnostics.faculty.length ? <div className="table-wrap"><table className="timetable-diagnostic-table"><thead><tr><th>Faculty</th><th>Assigned subject-class upper bound</th><th>Weekly limit</th><th>Available classes</th><th>Shortfall / excess</th></tr></thead><tbody>
      {diagnostics.faculty.map((faculty) => <tr key={faculty.faculty_id}><td>{faculty.faculty_name}</td><td>{faculty.assigned_subject_period_upper_bound}</td><td>{faculty.weekly_limit ?? 'Not configured'}</td><td>{faculty.available_teaching_periods}</td><td className={faculty.workload_excess || faculty.availability_shortfall ? 'diagnostic-error' : ''}>Workload +{faculty.workload_excess} · Availability +{faculty.availability_shortfall}</td></tr>)}
    </tbody></table></div> : <p>No active faculty assignments matched the selected subjects.</p>}
    {diagnostics.notes.map((note, index) => <p className="timetable-diagnostic-note" key={index}>{note}</p>)}
  </section>
}

function TimetablePage() {
  const { selectedBranchId, selectedBranch } = useBranch()
  const { isAuthenticated } = useAuth()
  const [academicYears, setAcademicYears] = useState([])
  const [classSections, setClassSections] = useState([])
  const [selectedYearId, setSelectedYearId] = useState('')
  const [selectedSectionIds, setSelectedSectionIds] = useState([])
  const [isLoadingOptions, setIsLoadingOptions] = useState(true)
  const [isChecking, setIsChecking] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [checkError, setCheckError] = useState('')
  const [result, setResult] = useState(null)
  const [generation, setGeneration] = useState(null)
  const [displayDetails, setDisplayDetails] = useState({ subjects: new Map(), faculty: new Map() })
  const [crcNames, setCrcNames] = useState({})
  const [isGenerating, setIsGenerating] = useState(false)
  const [isPreviewOutdated, setIsPreviewOutdated] = useState(false)
  const inputRevision = useRef(0)
  const branchRequest = useRef(0)
  const activeBranchId = useRef(selectedBranchId)
  activeBranchId.current = selectedBranchId
  const saveRequestId = useRef(null)
  const [isSavingTimetable, setIsSavingTimetable] = useState(false)
  const [saveMessage, setSaveMessage] = useState(null)
  const [feedbackRating, setFeedbackRating] = useState('')
  const [feedbackCategories, setFeedbackCategories] = useState({})
  const [feedbackComments, setFeedbackComments] = useState('')
  const [isSubmittingFeedback, setIsSubmittingFeedback] = useState(false)
  const [submittedFeedbackKey, setSubmittedFeedbackKey] = useState(null)
  const [feedbackMessage, setFeedbackMessage] = useState(null)

  const loadOptions = useCallback(async () => {
    const requestId = ++branchRequest.current
    const branchId = selectedBranchId
    setIsLoadingOptions(true)
    setLoadError('')
    try {
      const options = await getTimetableSetupOptions(branchId)
      if (requestId !== branchRequest.current || String(activeBranchId.current) !== String(branchId)) return
      setAcademicYears(options.academicYears)
      setClassSections(options.classSections)
      const initialYear = options.academicYears.find((year) => year.is_active) ?? options.academicYears[0]
      setSelectedYearId(initialYear?.id ?? '')
      setSelectedSectionIds([])
    } catch (error) {
      if (requestId === branchRequest.current && String(activeBranchId.current) === String(branchId)) setLoadError(error.message || 'Unable to load timetable setup data.')
    } finally {
      if (requestId === branchRequest.current) setIsLoadingOptions(false)
    }
  }, [selectedBranchId])

  useEffect(() => {
    inputRevision.current += 1
    saveRequestId.current = null
    setSelectedSectionIds([]); setResult(null); setGeneration(null)
    setCheckError(''); setSaveMessage(null); setLoadError(''); setIsPreviewOutdated(false)
    setIsChecking(false); setIsGenerating(false); setIsSavingTimetable(false)
    loadOptions()
  }, [loadOptions])

  useEffect(() => subscribeToTimetableInputChanges(() => {
    inputRevision.current += 1
    saveRequestId.current = null
    setResult(null)
    setGeneration(null)
    setCrcNames({})
    setIsPreviewOutdated(true)
    setCheckError('')
    const requestId = ++branchRequest.current
    const branchId = selectedBranchId
    getTimetableSetupOptions(branchId).then((options) => {
      if (requestId !== branchRequest.current || String(activeBranchId.current) !== String(branchId)) return
      setAcademicYears(options.academicYears)
      setClassSections(options.classSections)
      setSelectedSectionIds((current) => current.filter((id) => options.classSections.some((section) => section.id === id)))
    }).catch((error) => { if (requestId === branchRequest.current && String(activeBranchId.current) === String(branchId)) setLoadError(error.message || 'Unable to refresh timetable sections after data changed.') })
  }), [selectedBranchId])

  const visibleSections = useMemo(
    () => classSections.filter((section) => section.academic_year_id === selectedYearId),
    [classSections, selectedYearId],
  )
  const selectedYear = academicYears.find((year) => year.id === selectedYearId)
  const groupedErrors = useMemo(() => {
    if (!result) return []
    const groups = new Map()
    for (const issue of result.errors) {
      const category = issueCategory(issue)
      if (category.startsWith('Faculty') || category === 'Missing faculty assignments') continue
      if (!groups.has(category)) groups.set(category, [])
      groups.get(category).push(issue)
    }
    return [...groups.entries()]
  }, [result])
  const facultyIssues = result ? [...result.errors, ...result.warnings].filter((issue) => issueCategory(issue).startsWith('Faculty') || issue.code === 'subject_without_active_faculty') : []

  function toggleSection(sectionId) {
    setSelectedSectionIds((current) => current.includes(sectionId)
      ? current.filter((id) => id !== sectionId)
      : [...current, sectionId])
    setResult(null)
    setGeneration(null)
    setCheckError('')
  }

  function toggleAllSections() {
    setSelectedSectionIds((current) => current.length === visibleSections.length
      ? []
      : visibleSections.map((section) => section.id))
    setResult(null)
    setGeneration(null)
    setCheckError('')
  }

  function changeAcademicYear(yearId) {
    setSelectedYearId(yearId)
    setSelectedSectionIds([])
    setResult(null)
    setGeneration(null)
    setCheckError('')
  }

  async function checkReadiness(event) {
    event.preventDefault()
    if (!selectedSectionIds.length) {
      setCheckError('Select at least one class section to check readiness.')
      setResult(null)
      return
    }
    setIsChecking(true)
    setCheckError('')
    setResult(null)
    const revision = inputRevision.current
    try {
      const nextResult = await validateTimetable(selectedBranchId, selectedSectionIds)
      if (revision === inputRevision.current && String(activeBranchId.current) === String(selectedBranchId)) {
        setResult(nextResult)
        setIsPreviewOutdated(false)
      } else {
        setIsPreviewOutdated(true)
      }
    } catch (error) {
      if (String(activeBranchId.current) === String(selectedBranchId)) setCheckError(error.message || 'The readiness check could not be completed.')
    } finally {
      setIsChecking(false)
    }
  }

  async function generatePreview() {
    if (!selectedYearId || !selectedSectionIds.length) return
    setIsGenerating(true)
    setGeneration(null)
    setDisplayDetails({ subjects: new Map(), faculty: new Map() })
    setFeedbackRating('')
    setFeedbackCategories({})
    setFeedbackComments('')
    setFeedbackMessage(null)
    setCheckError('')
    const revision = inputRevision.current
    try {
      const nextGeneration = await generateTimetablePreview(selectedBranchId, selectedYearId, selectedSectionIds)
      let nextDisplayDetails = { subjects: new Map(), faculty: new Map() }
      let nextCrcNames = {}
      try {
        nextDisplayDetails = await getTimetableDisplayDetails(nextGeneration.entries, selectedBranchId)
      } catch (detailsError) {
        setCheckError(detailsError.message || 'Subject and faculty contact details could not be loaded.')
      }
      try {
        const selectedSections = classSections.filter((section) => selectedSectionIds.includes(section.id))
        const scopedNames = await getCrcNamesForScopes(selectedSections.map((section) => ({
          branch_id: section.branch_id,
          academic_year_id: section.academic_year_id,
          semester_number: section.semester_number,
        })))
        nextCrcNames = Object.fromEntries(selectedSections.map((section) => [section.id, scopedNames[crcScopeKey(section)] || '']))
      } catch (crcError) {
        setCheckError(crcError.message || 'CRC information could not be loaded.')
      }
      if (revision === inputRevision.current && String(activeBranchId.current) === String(selectedBranchId)) {
        setDisplayDetails(nextDisplayDetails)
        setCrcNames(nextCrcNames)
        setGeneration(nextGeneration)
        saveRequestId.current = null
        setIsPreviewOutdated(false)
      } else {
        setIsPreviewOutdated(true)
      }
    } catch (error) {
      if (String(activeBranchId.current) === String(selectedBranchId)) setCheckError(error.message || 'Timetable preview generation failed.')
    } finally {
      setIsGenerating(false)
    }
  }

  async function downloadGeneratedPdf() {
    try {
      const name = generation?.entries.find((entry) => selectedSectionIds.includes(entry.section_id))?.section_name || 'timetable'
      await downloadOfficialTimetablePdf(document.querySelectorAll('.official-timetable'), `${name}-${selectedYear?.name || 'timetable'}`)
    } catch (error) {
      setCheckError(error.message || 'The timetable PDF could not be created.')
    }
  }

  async function submitFeedback(event) {
    event.preventDefault()
    const candidateKey = getTimetableFeedbackKey(generation)
    if (!canSubmitAdministratorFeedback(generation, isAuthenticated, isSubmittingFeedback, submittedFeedbackKey)) return

    setIsSubmittingFeedback(true)
    setFeedbackMessage(null)
    try {
      const payload = createTimetableFeedbackPayload(generation, {
        rating: Number(feedbackRating),
        categories: feedbackCategories,
        comments: feedbackComments,
      })
      await submitAdministratorTimetableFeedback(payload)
      setSubmittedFeedbackKey(candidateKey)
      setFeedbackMessage({ type: 'success', text: 'Administrator feedback submitted. Thank you.' })
    } catch (error) {
      const text = getTimetableFeedbackErrorMessage(error)
      if (error.status === 409) setSubmittedFeedbackKey(candidateKey)
      setFeedbackMessage({ type: error.status === 409 ? 'notice' : 'error', text })
    } finally {
      setIsSubmittingFeedback(false)
    }
  }

  async function saveCurrentTimetable() {
    if (!generation || !['OPTIMAL', 'FEASIBLE'].includes(generation.status) || !generation.entries.length || !generation.input_fingerprint) return
    if (!window.confirm('Save this validated timetable as a new version? Previously saved versions will be preserved.')) return
    if (!saveRequestId.current) saveRequestId.current = crypto.randomUUID()
    const branchId = selectedBranchId
    setIsSavingTimetable(true)
    setSaveMessage(null)
    try {
      const saved = await saveTimetable({
        save_request_id: saveRequestId.current,
        branch_id: branchId,
        academic_year_id: selectedYearId,
        section_ids: selectedSectionIds,
        input_fingerprint: generation.input_fingerprint,
        entries: generation.entries,
      })
      if (String(activeBranchId.current) === String(branchId)) {
        saveRequestId.current = null
        setSaveMessage({ type: 'success', text: `Saved timetable version ${saved.version_number}.` })
      }
    } catch (error) {
      if (String(activeBranchId.current) === String(branchId)) setSaveMessage({ type: 'error', text: error.message || 'The timetable could not be saved.' })
      if (error.status === 409) {
        inputRevision.current += 1
        setResult(null)
        setGeneration(null)
        setIsPreviewOutdated(true)
      }
    } finally {
      setIsSavingTimetable(false)
    }
  }

  const qualityDisplay = getTimetableQualityDisplay(generation?.quality)
  const generationSeconds = getTimetableGenerationSeconds(generation)
  const feedbackCandidateKey = getTimetableFeedbackKey(generation)
  const feedbackAlreadySubmitted = Boolean(feedbackCandidateKey && submittedFeedbackKey === feedbackCandidateKey)

  return <main className="timetable-page">
    <div className="page-heading timetable-heading">
      <div>
        <p className="eyebrow">Timetable planning</p>
        <h1>Timetable Readiness Check</h1>
        <p className="page-subtitle">{selectedBranch?.name || 'Selected branch'} · Check its sections for the data needed before timetable generation.</p>
      </div>
    </div>

    {loadError && <div className="timetable-message error" role="alert">
      <span>{loadError}</span><button className="secondary-button" type="button" onClick={loadOptions}>Try again</button>
    </div>}

    <section className="timetable-card" aria-labelledby="readiness-selection-title">
      <div className="section-heading"><div><h2 id="readiness-selection-title">Choose sections</h2><p>Sections from one academic year can be checked together.</p></div></div>
      {isLoadingOptions ? <p className="timetable-loading" role="status">Loading academic years and class sections…</p> : <form onSubmit={checkReadiness}>
        <div className="timetable-selection-grid">
          <label className="timetable-year-field">Academic year
            <select value={selectedYearId} onChange={(event) => changeAcademicYear(event.target.value)} disabled={!academicYears.length}>
              {!academicYears.length && <option value="">No academic years found</option>}
              {academicYears.map((year) => <option key={year.id} value={year.id}>{year.name}{year.is_active ? ' · Active' : ' · Inactive'}</option>)}
            </select>
          </label>
          <div className="timetable-section-picker">
            <div className="timetable-picker-heading">
              <div><h3>Class sections</h3><p>{selectedSectionIds.length} selected</p></div>
              {visibleSections.length > 0 && <button className="text-button" type="button" onClick={toggleAllSections}>
                {selectedSectionIds.length === visibleSections.length ? 'Clear selection' : 'Select all'}
              </button>}
            </div>
            {!selectedYearId ? <p className="timetable-empty-note">Add an academic year in Academic Setup to continue.</p>
              : visibleSections.length === 0 ? <p className="timetable-empty-note">No class sections are configured for this academic year.</p>
                : <div className="timetable-section-list">{visibleSections.map((section) => <label className="timetable-section-option" key={section.id}>
                  <input type="checkbox" checked={selectedSectionIds.includes(section.id)} onChange={() => toggleSection(section.id)} />
                  <span><strong>{formatTimetableSectionLabel(section)}</strong><small>Year {section.year_of_study} · Semester {section.semester_number} · {section.student_count} students</small></span>
                </label>)}</div>}
          </div>
        </div>
        {selectedYear && !selectedYear.is_active && <p className="timetable-inline-note">This academic year is inactive. The backend readiness check will report it as a blocking issue.</p>}
        {checkError && <div className="timetable-message error" role="alert">{checkError}</div>}
        <div className="timetable-form-actions"><button className="primary-button" type="submit" disabled={isChecking || isLoadingOptions || !selectedSectionIds.length}>
          {isChecking ? 'Checking readiness…' : 'Check Readiness'}
        </button></div>
      </form>}
    </section>

    {isPreviewOutdated && <div className="timetable-message warning" role="status">
      Timetable inputs changed. The previous readiness result and preview were cleared; check readiness and generate again.
    </div>}

    {result && <section className="timetable-results" aria-labelledby="readiness-results-title" aria-live="polite">
      <div className={`timetable-readiness-banner ${result.ready ? 'ready' : 'blocked'}`}>
        <div><p className="eyebrow">Readiness result</p><h2 id="readiness-results-title">{result.ready ? 'Ready for timetable generation' : 'Readiness requirements not met'}</h2>
          <p>{result.ready ? 'The selected sections passed the current readiness checks.' : `${result.errors.length} blocking issue${result.errors.length === 1 ? '' : 's'} need attention before generation.`}</p></div>
        <span className="timetable-status-tag">{result.ready ? 'Ready' : 'Blocked'}</span>
      </div>

      <section className="timetable-card" aria-label="Readiness summary">
        <div className="section-heading"><div><h2>Scheduling inputs</h2><p>Counts returned by the backend for this check.</p></div></div>
        <div className="timetable-summary-grid">
          <article><span>Sections</span><strong>{result.summary.sections}</strong></article>
          <article><span>Subjects</span><strong>{result.summary.subjects}</strong></article>
          <article><span>Faculty</span><strong>{result.summary.faculty}</strong></article>
          <article><span>Active classrooms</span><strong>{result.summary.classrooms}</strong></article>
          <article><span>Saved time slots</span><strong>{result.summary.configured_time_slots}</strong></article>
          <article><span>Teaching classes</span><strong>{result.summary.available_teaching_slots}</strong></article>
          <article><span>Break blocks</span><strong>{result.summary.break_slots}</strong></article>
        </div>
      </section>

      {result.ready && <section className="timetable-card" aria-labelledby="generate-preview-title">
        <div className="section-heading"><div><h2 id="generate-preview-title">Generate timetable preview</h2><p>CP-SAT will find a conflict-free weekly arrangement. The preview is not saved.</p></div>
          <button className="primary-button" type="button" onClick={generatePreview} disabled={isGenerating || isChecking}>{isGenerating ? 'Solving timetable…' : 'Generate Preview'}</button>
        </div>
      </section>}

      {generation && <section className="timetable-card" aria-labelledby="generation-result-title" aria-live="polite">
        <div className={`timetable-readiness-banner ${generation.status === 'OPTIMAL' || generation.status === 'FEASIBLE' ? 'ready' : 'blocked'}`}>
          <div><p className="eyebrow">CP-SAT generation status</p><h2 id="generation-result-title">{generation.status === 'OPTIMAL' || generation.status === 'FEASIBLE' ? 'Timetable preview generated' : generation.status === 'VALIDATION_FAILED' ? 'Timetable failed final validation' : generation.status === 'NOT_READY' ? 'Readiness requirements not met' : 'No timetable preview found'}</h2><p>{generation.message}</p></div>
          <span className="timetable-status-tag">{generation.status}</span>
        </div>
        {generation.errors.length > 0 && issueList(generation.errors, '')}
        {generationDiagnostics(generation.diagnostics)}
        {qualityDisplay && <aside className="timetable-quality-panel" aria-label="ML-assisted quality estimate">
          <div className="timetable-quality-score">
            <span>{qualityDisplay.trainingStatus === 'activated' ? 'Feedback-trained ML estimate' : 'Rule-based quality estimate'}</span>
            <strong>{qualityDisplay.score}<small> / 100</small></strong>
            {qualityDisplay.trainingStatus === 'activated'
              ? <small>{qualityDisplay.trainingDatasetSize} reviewed candidates · model {qualityDisplay.modelVersion}</small>
              : <small>Feedback model not activated: {qualityDisplay.trainingNote.replaceAll('_', ' ')}</small>}
          </div>
          <div className="timetable-quality-breakdown">
            <h3>Rule-based breakdown{qualityDisplay.ruleScore === null ? '' : ` · score ${qualityDisplay.ruleScore}/100`}</h3>
            {qualityDisplay.breakdown.length > 0
              ? <ul>{qualityDisplay.breakdown.map((item) => <li key={item.label}><span>{item.label}</span><strong>−{item.points.toFixed(1)} points</strong></li>)}</ul>
              : <p>{qualityDisplay.breakdownAvailable ? 'No quality deductions.' : 'Breakdown unavailable.'}</p>}
          </div>
        </aside>}
        {(generation.status === 'OPTIMAL' || generation.status === 'FEASIBLE') && generation.entries.length > 0 && generation.input_fingerprint && <div className="timetable-save-actions">
          <button className="primary-button" type="button" onClick={saveCurrentTimetable} disabled={isSavingTimetable}>
            {isSavingTimetable ? 'Saving timetable…' : 'Save Timetable'}
          </button>
          {saveMessage && <p className={`timetable-save-message ${saveMessage.type}`} role={saveMessage.type === 'error' ? 'alert' : 'status'}>
            {saveMessage.text}{saveMessage.type === 'success' && <> <Link to="/saved-timetables">View saved timetables</Link></>}
          </p>}
        </div>}
        {(generation.status === 'OPTIMAL' || generation.status === 'FEASIBLE') && generation.teaching_slots.length > 0 && <div className="timetable-preview-sections">
          {selectedSectionIds.map((sectionId) => {
            const sectionName = generation.entries.find((entry) => entry.section_id === sectionId)?.section_name || classSections.find((section) => section.id === sectionId)?.section_name || 'Section'
            const periods = buildTimetableColumns(generation.teaching_slots, generation.break_slots ?? [])
            const sectionData = classSections.find((item) => item.id === sectionId) || {}
            return <OfficialTimetable key={sectionId} section={{ ...sectionData, section_id: sectionId, section_name: sectionName, branch_name: selectedBranch?.name }} entries={generation.entries.filter((entry) => entry.section_id === sectionId)} periods={periods} academicYear={selectedYear?.name} crcName={crcNames[sectionId]} subjectDetails={displayDetails.subjects} facultyDetails={displayDetails.faculty} />
          })}
        </div>}
        <div className="timetable-preview-note"><span>{generation.scheduled_periods} teaching classes · generation time {generationSeconds === null ? 'unavailable' : `${generationSeconds.toFixed(2)}s`} · no database records saved</span><button className="secondary-button" type="button" onClick={downloadGeneratedPdf}>Download PDF</button></div>
        {(generation.status === 'OPTIMAL' || generation.status === 'FEASIBLE') && generation.entries.length > 0 && <section className="timetable-feedback" aria-labelledby="timetable-feedback-title">
          <div className="section-heading"><div><h2 id="timetable-feedback-title">Administrator feedback</h2><p>Rate this generated candidate. Your feedback is linked to this preview.</p></div></div>
          {!feedbackCandidateKey
            ? <p className="timetable-feedback-unavailable" role="status">Feedback is unavailable because this backend response did not include a candidate reference.</p>
            : <form className="timetable-feedback-form" onSubmit={submitFeedback}>
              <label className="timetable-feedback-field">Overall rating
                <select value={feedbackRating} onChange={(event) => setFeedbackRating(event.target.value)} required disabled={feedbackAlreadySubmitted || isSubmittingFeedback}>
                  <option value="">Choose a rating</option>
                  {[1, 2, 3, 4, 5].map((rating) => <option key={rating} value={rating}>{rating} {rating === 1 ? 'star' : 'stars'}</option>)}
                </select>
              </label>
              <div className="timetable-feedback-categories" aria-label="Structured feedback categories">
                {TIMETABLE_FEEDBACK_CATEGORIES.map((category) => <label className="timetable-feedback-field" key={category.key}>
                  {category.label}
                  <select value={feedbackCategories[category.key] ?? ''} onChange={(event) => setFeedbackCategories((current) => ({ ...current, [category.key]: event.target.value }))} disabled={feedbackAlreadySubmitted || isSubmittingFeedback}>
                    <option value="">Not rated</option>
                    {category.options.map((option) => <option key={option} value={option}>{option[0].toUpperCase() + option.slice(1)}</option>)}
                  </select>
                </label>)}
              </div>
              <label className="timetable-feedback-field">Comments (optional)
                <textarea value={feedbackComments} onChange={(event) => setFeedbackComments(event.target.value)} maxLength={4000} rows={3} disabled={feedbackAlreadySubmitted || isSubmittingFeedback} placeholder="Add a note about this timetable candidate" />
              </label>
              <div className="timetable-feedback-actions">
                <button className="primary-button" type="submit" disabled={!canSubmitAdministratorFeedback(generation, isAuthenticated, isSubmittingFeedback, submittedFeedbackKey) || !feedbackRating}>
                  {isSubmittingFeedback ? 'Submitting feedback…' : feedbackAlreadySubmitted ? 'Feedback submitted' : 'Submit feedback'}
                </button>
                {feedbackMessage && <p className={`timetable-feedback-message ${feedbackMessage.type}`} role={feedbackMessage.type === 'error' ? 'alert' : 'status'}>{feedbackMessage.text}</p>}
              </div>
            </form>}
        </section>}
      </section>}

      <section className="timetable-card" aria-labelledby="section-subject-match-title">
        <div className="section-heading"><div><h2 id="section-subject-match-title">Subject matches by section</h2><p>Subjects are matched using branch ID, year of study, and semester.</p></div><Link className="text-button" to="/subjects">Open Subject Management</Link></div>
        <div className="timetable-match-list">{result.section_subject_matches.map((match) => <article className="timetable-match-card" key={match.section_id}>
          <div className="timetable-match-heading"><div><h3>{match.section_name}</h3><p>Branch {match.branch_code || match.branch_id} · Year {match.year_of_study} · Semester {match.semester_number}</p></div>
            <span className={match.active_subjects.length ? 'timetable-count match-count' : 'timetable-count error-count'}>{match.active_subjects.length} active</span>
          </div>
          {!match.active_subjects.length && <div className="timetable-action-note" role="note">
            No active subject matches these exact values. In Subject Management, add or edit a subject with this branch, year, and semester. Inactive matches are listed below; inspect them before enabling any existing record. Do not create a subject unless it belongs in your syllabus.
          </div>}
          {match.active_subjects.length > 0 && <div className="timetable-match-subjects"><strong>Active subjects</strong><ul>{match.active_subjects.map((subject) => <li key={subject.id}>{subject.subject_code} — {subject.subject_name} · {subject.activity_type && subject.activity_type !== 'normal' ? sectionActivityLabel(subject.activity_type) : subject.subject_type} · {subject.periods_per_week} classes/week · {subject.consecutive_periods} consecutive</li>)}</ul></div>}
          {match.inactive_subjects.length > 0 && <details className="timetable-inactive-matches"><summary>{match.inactive_subjects.length} matching inactive subject{match.inactive_subjects.length === 1 ? '' : 's'}</summary><ul>{match.inactive_subjects.map((subject) => <li key={subject.id}>{subject.subject_code} — {subject.subject_name} · {subject.activity_type && subject.activity_type !== 'normal' ? sectionActivityLabel(subject.activity_type) : subject.subject_type} · {subject.periods_per_week} classes/week</li>)}</ul></details>}
        </article>)}</div>
      </section>

      {result.summary.configured_time_slots === 0 && <section className="timetable-card timetable-setup-next" aria-labelledby="time-slots-next-title">
        <h2 id="time-slots-next-title">Working days and classes are not saved</h2>
        <p>The backend found zero records in <code>time_slots</code>. In Academic Setup, select working days, enter valid start and end times, mark break blocks, and choose <strong>Save schedule</strong>. Return here and run the check again.</p>
        <Link className="primary-button" to="/academic">Open Academic Setup</Link>
      </section>}
      {result.summary.configured_time_slots > 0 && result.summary.available_teaching_slots === 0 && <section className="timetable-card timetable-setup-next" aria-labelledby="time-slots-next-title">
        <h2 id="time-slots-next-title">No saved teaching classes</h2>
        <p>The backend found {result.summary.configured_time_slots} saved time slot{result.summary.configured_time_slots === 1 ? '' : 's'}, all marked as breaks. Mark at least one class as a teaching block in Academic Setup and save the schedule.</p>
        <Link className="primary-button" to="/academic">Open Academic Setup</Link>
      </section>}

      {facultyIssues.length > 0 && <section className="timetable-card" aria-labelledby="faculty-issues-title">
        <div className="section-heading"><div><h2 id="faculty-issues-title">Faculty-related issues</h2><p>Assignments, active status, workload limits, and explicit availability.</p></div><Link className="text-button" to="/faculty">Open Faculty Management</Link></div>
        {issueList(facultyIssues, 'No faculty issues were returned.')}
      </section>}

      <section className="timetable-card" aria-labelledby="blocking-issues-title">
        <div className="section-heading"><div><h2 id="blocking-issues-title">Blocking issues</h2><p>These conditions must be resolved before timetable generation.</p></div><span className="timetable-count error-count">{result.errors.length}</span></div>
        {groupedErrors.length ? <div className="timetable-issue-groups">{groupedErrors.map(([category, issues]) => <section className="timetable-issue-group" key={category}>
          <h3>{category}</h3>{issueList(issues, '')}
        </section>)}</div> : issueList([], 'No blocking issues were found.')}
      </section>

      <section className="timetable-card" aria-labelledby="readiness-warnings-title">
        <div className="section-heading"><div><h2 id="readiness-warnings-title">Warnings</h2><p>Review these notes as part of setup.</p></div><span className="timetable-count warning-count">{result.warnings.length}</span></div>
        {issueList(result.warnings, 'No warnings were returned.')}
      </section>
    </section>}
  </main>
}

export default TimetablePage
