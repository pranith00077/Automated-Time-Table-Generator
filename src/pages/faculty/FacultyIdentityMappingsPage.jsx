import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ActionIconButton } from '../../components/ActionIconButton.jsx'
import {
  createFacultyIdentityMapping,
  deleteFacultyIdentityMapping,
  getFacultyIdentityMappings,
  updateFacultyIdentityMapping,
} from '../../services/timetableApi.js'
import { useScrollToForm } from '../../hooks/useScrollToForm.js'
import '../../styles/faculty.css'

const EMPTY_FORM = { faculty_id: '', auth_user_id: '' }

export default function FacultyIdentityMappingsPage() {
  const mappingFormRef = useRef(null)
  const requestMappingFormFocus = useScrollToForm(mappingFormRef)
  const [faculty, setFaculty] = useState([])
  const [mappings, setMappings] = useState([])
  const [form, setForm] = useState(EMPTY_FORM)
  const [editingId, setEditingId] = useState(null)
  const [isLoading, setIsLoading] = useState(true)
  const [isSaving, setIsSaving] = useState(false)
  const [message, setMessage] = useState(null)

  const load = useCallback(async () => {
    try {
      const result = await getFacultyIdentityMappings()
      setFaculty(result.faculty ?? [])
      setMappings(result.mappings ?? [])
      setMessage(null)
      return true
    } catch (error) {
      setMessage({ type: 'error', text: error.message })
      return false
    } finally {
      setIsLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load])

  const occupiedFacultyIds = useMemo(() => new Set(
    mappings.filter((mapping) => mapping.id !== editingId).map((mapping) => String(mapping.faculty_id)),
  ), [mappings, editingId])
  const occupiedAuthUserIds = useMemo(() => new Set(
    mappings.filter((mapping) => mapping.id !== editingId).map((mapping) => String(mapping.auth_user_id).toLowerCase()),
  ), [mappings, editingId])

  function startEdit(mapping) {
    setEditingId(mapping.id)
    setForm({ faculty_id: mapping.faculty_id, auth_user_id: mapping.auth_user_id })
    setMessage(null)
    requestMappingFormFocus()
  }

  function resetForm() {
    setEditingId(null)
    setForm(EMPTY_FORM)
    setMessage(null)
  }

  async function submit(event) {
    event.preventDefault()
    if (isSaving) return
    setIsSaving(true)
    setMessage(null)
    try {
      if (editingId) await updateFacultyIdentityMapping(editingId, form)
      else await createFacultyIdentityMapping(form)
      if (!await load()) return
      setEditingId(null)
      setForm(EMPTY_FORM)
      setMessage({ type: 'success', text: editingId ? 'Faculty login mapping updated.' : 'Faculty login mapping created.' })
    } catch (error) {
      setMessage({ type: 'error', text: error.message })
    } finally {
      setIsSaving(false)
    }
  }

  async function remove(mapping) {
    const name = mapping.faculty_name || mapping.employee_code || 'this faculty member'
    if (!window.confirm(`Remove the login mapping for ${name}? This does not delete the faculty record or Auth user.`)) return
    setMessage(null)
    try {
      await deleteFacultyIdentityMapping(mapping.id)
      if (editingId === mapping.id) resetForm()
      if (!await load()) return
      setMessage({ type: 'success', text: 'Faculty login mapping removed.' })
    } catch (error) {
      setMessage({ type: 'error', text: error.message })
    }
  }

  return <main className="faculty-page faculty-login-page">
    <header className="faculty-heading">
      <div><p className="eyebrow">Administrator setup</p><h1>Faculty login mappings</h1>
        <p className="page-subtitle">Link an existing faculty record to an existing Supabase Auth account. This page does not create accounts.</p>
      </div>
    </header>

    {message && <p className={`setup-message ${message.type}`} role={message.type === 'error' ? 'alert' : 'status'}>{message.text}</p>}

    <section className="faculty-card" aria-labelledby="faculty-mapping-form-title">
      <div className="section-heading"><div><h2 id="faculty-mapping-form-title">{editingId ? 'Update mapping' : 'Add mapping'}</h2>
        <p>Use the Auth user UUID for an account that already exists. The database rejects unknown IDs and duplicate mappings.</p></div></div>
      <form ref={mappingFormRef} className="setup-form faculty-form" onSubmit={submit}>
        <label>Faculty record
          <select required value={form.faculty_id} onChange={(event) => setForm((current) => ({ ...current, faculty_id: event.target.value }))} disabled={isLoading || isSaving}>
            <option value="">Select an existing faculty record</option>
            {faculty.filter((member) => !occupiedFacultyIds.has(String(member.id)) || String(member.id) === String(form.faculty_id)).map((member) => (
              <option key={member.id} value={member.id}>{member.full_name} · {member.employee_code}{member.is_active ? '' : ' · inactive'}</option>
            ))}
          </select>
        </label>
        <label>Existing Supabase Auth user UUID
          <input required type="text" inputMode="text" autoComplete="off" value={form.auth_user_id}
            onChange={(event) => setForm((current) => ({ ...current, auth_user_id: event.target.value.trim() }))}
            placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" disabled={isSaving} />
        </label>
        <div className="form-actions">
          <button className="primary-button" type="submit" disabled={isLoading || isSaving || !form.faculty_id || !form.auth_user_id || occupiedAuthUserIds.has(form.auth_user_id.toLowerCase())}>
            {isSaving ? 'Saving…' : editingId ? 'Update mapping' : 'Create mapping'}
          </button>
          {editingId && <button className="secondary-button" type="button" onClick={resetForm} disabled={isSaving}>Cancel</button>}
        </div>
      </form>
      {form.auth_user_id && occupiedAuthUserIds.has(form.auth_user_id.toLowerCase()) && <p className="setup-message error" role="alert">That Auth user is already mapped to a faculty record.</p>}
    </section>

    <section className="faculty-card" aria-labelledby="faculty-mapping-list-title">
      <div className="section-heading"><div><h2 id="faculty-mapping-list-title">Current mappings</h2><p>Faculty can read their own mapping but cannot create, change, or remove mappings.</p></div></div>
      {isLoading ? <p role="status">Loading mappings…</p> : <div className="table-wrap"><table className="faculty-table">
        <thead><tr><th>Faculty</th><th>Auth user UUID</th><th>Created</th><th>Actions</th></tr></thead>
        <tbody>{mappings.map((mapping) => <tr key={mapping.id}>
          <td>{mapping.faculty_name} <span className="muted">{mapping.employee_code}</span></td>
          <td><code>{mapping.auth_user_id}</code></td>
          <td>{mapping.created_at ? new Date(mapping.created_at).toLocaleString() : '—'}</td>
          <td><div className="row-actions">
            <ActionIconButton action="edit" label={`Edit mapping for ${mapping.faculty_name}`} onClick={() => startEdit(mapping)} />
            <button className="text-button danger" type="button" onClick={() => remove(mapping)}>Remove</button>
          </div></td>
        </tr>)}
        {mappings.length === 0 && <tr><td colSpan="4" className="empty-cell">No faculty login mappings exist yet.</td></tr>}</tbody>
      </table></div>}
    </section>
  </main>
}
