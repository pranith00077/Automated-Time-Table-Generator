import { useCallback, useEffect, useMemo, useState } from 'react'
import { getLaboratoryFacultyOptions, saveLaboratoryFacultyAssignment } from '../services/timetableApi.js'
import { useBranch } from '../context/BranchContext.jsx'

const offeringKey = (offering) => `${offering.section_id}:${offering.subject_id}`

export function LaboratoryFacultyAssignments() {
  const { selectedBranchId } = useBranch()
  const [options, setOptions] = useState({ offerings: [], faculty: [] })
  const [selectedKey, setSelectedKey] = useState('')
  const [primaryId, setPrimaryId] = useState('')
  const [assistantIds, setAssistantIds] = useState([])
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState(null)

  const loadOptions = useCallback(async () => {
    if (!selectedBranchId) return
    setLoading(true)
    try {
      const result = await getLaboratoryFacultyOptions(selectedBranchId)
      setOptions(result)
      setSelectedKey((current) => result.offerings.some((row) => offeringKey(row) === current)
        ? current
        : offeringKey(result.offerings[0] || {}))
      setMessage(null)
    } catch (error) {
      setOptions({ offerings: [], faculty: [] })
      setMessage({ type: 'error', text: error.message || 'Laboratory assignments could not be loaded.' })
    } finally {
      setLoading(false)
    }
  }, [selectedBranchId])

  useEffect(() => {
    setSelectedKey('')
    setPrimaryId('')
    setAssistantIds([])
    setMessage(null)
    loadOptions()
  }, [selectedBranchId, loadOptions])

  const selectedOffering = useMemo(() => options.offerings.find((row) => offeringKey(row) === selectedKey) ?? null, [options.offerings, selectedKey])
  useEffect(() => {
    setPrimaryId(selectedOffering?.primary_faculty_id || '')
    setAssistantIds((selectedOffering?.assistant_faculty || []).map((item) => item.faculty_id))
  }, [selectedOffering])

  function toggleAssistant(id, checked) {
    setAssistantIds((current) => checked
      ? current.includes(id) ? current : [...current, id]
      : current.filter((value) => value !== id))
  }

  async function submit(event) {
    event.preventDefault()
    if (!selectedOffering) return
    if (!primaryId) { setMessage({ type: 'error', text: 'Choose one primary faculty member.' }); return }
    if (assistantIds.length === 0) { setMessage({ type: 'error', text: 'Choose at least one assistant faculty member.' }); return }
    if (assistantIds.includes(primaryId)) { setMessage({ type: 'error', text: 'The primary faculty member cannot also be an assistant.' }); return }
    setSaving(true)
    setMessage(null)
    try {
      await saveLaboratoryFacultyAssignment({
        branch_id: selectedBranchId,
        section_id: selectedOffering.section_id,
        subject_id: selectedOffering.subject_id,
        primary_faculty_id: primaryId,
        assistant_faculty_ids: [...new Set(assistantIds)],
      })
      await loadOptions()
      setMessage({ type: 'success', text: 'Laboratory faculty assignment saved.' })
    } catch (error) {
      setMessage({ type: 'error', text: error.message || 'Laboratory faculty assignment could not be saved.' })
    } finally {
      setSaving(false)
    }
  }

  const currentInactive = [
    ...(selectedOffering?.primary_faculty_id && !options.faculty.some((item) => item.id === selectedOffering.primary_faculty_id)
      ? [{ id: selectedOffering.primary_faculty_id, full_name: selectedOffering.primary_faculty_name, inactive: true }] : []),
    ...(selectedOffering?.assistant_faculty || []).filter((item) => !options.faculty.some((member) => member.id === item.faculty_id))
      .map((item) => ({ id: item.faculty_id, full_name: item.faculty_name, inactive: true })),
  ]
  const facultyChoices = [...options.faculty, ...currentInactive]

  return <section className="faculty-card lab-faculty-assignment" aria-labelledby="lab-faculty-assignment-title">
    <div className="section-heading"><div><p className="eyebrow">Laboratory staffing</p><h2 id="lab-faculty-assignment-title">Laboratory Faculty Assignments</h2>
      <p>Assign one primary faculty member and one or more assistants for each laboratory offering and class section.</p></div></div>
    {message && <p className={`setup-message ${message.type}`} role={message.type === 'error' ? 'alert' : 'status'}>{message.text}</p>}
    {loading ? <p role="status">Loading laboratory offerings…</p> : options.offerings.length === 0
      ? <p className="faculty-muted">No laboratory subject offerings are configured for this branch.</p>
      : <form className="lab-faculty-form" onSubmit={submit}>
        <label>Section and laboratory subject
          <select value={selectedKey} onChange={(event) => setSelectedKey(event.target.value)} disabled={saving}>
            {options.offerings.map((offering) => <option key={offeringKey(offering)} value={offeringKey(offering)} disabled={!offering.is_active}>
              Year {offering.year_of_study}, Semester {offering.semester_number} · Section {offering.section_name} · {offering.subject_code} — {offering.subject_name}{offering.is_active ? '' : ' (inactive subject)'}
            </option>)}
          </select>
        </label>
        {selectedOffering && <div className="lab-faculty-current" aria-live="polite">
          <strong>Current assignment</strong>
          <span>Primary: {selectedOffering.primary_faculty_name || 'Not assigned'}</span>
          <span>Assistants: {selectedOffering.assistant_faculty.length ? selectedOffering.assistant_faculty.map((item) => item.faculty_name || item.faculty_id).join(', ') : 'None assigned'}</span>
        </div>}
        <label>Primary Faculty
          <select required value={primaryId} onChange={(event) => {
            const nextPrimaryId = event.target.value
            setPrimaryId(nextPrimaryId)
            setAssistantIds((current) => current.filter((id) => id !== nextPrimaryId))
          }} disabled={saving || !selectedOffering?.is_active}>
            <option value="">Choose primary faculty</option>
            {facultyChoices.map((member) => <option key={member.id} value={member.id} disabled={member.inactive}>{member.full_name}{member.inactive ? ' (inactive; replace)' : ''}</option>)}
          </select>
        </label>
        <fieldset className="lab-assistant-choices" disabled={saving || !selectedOffering?.is_active}>
          <legend>Assistant Faculty <span>(choose one or more)</span></legend>
          <div>{facultyChoices.filter((member) => member.id !== primaryId).map((member) => <label key={member.id}>
            <input type="checkbox" checked={assistantIds.includes(member.id)} disabled={member.inactive && !assistantIds.includes(member.id)}
              onChange={(event) => toggleAssistant(member.id, event.target.checked)} />
            <span>{member.full_name}{member.inactive ? ' (inactive; remove)' : ''}</span>
          </label>)}</div>
          {!facultyChoices.some((member) => member.id !== primaryId && !member.inactive) && <p className="faculty-muted">No active assistant faculty are eligible for this branch.</p>}
        </fieldset>
        <div className="faculty-panel-actions"><button className="primary-button" disabled={saving || loading || !selectedOffering?.is_active}>
          {saving ? 'Saving assignment…' : selectedOffering?.assignment_id ? 'Update laboratory assignment' : 'Save laboratory assignment'}
        </button></div>
      </form>}
  </section>
}
