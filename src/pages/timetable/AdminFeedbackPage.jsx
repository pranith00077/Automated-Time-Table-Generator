import { useEffect, useMemo, useState } from 'react'
import { getAdministratorFeedbackHistory } from '../../services/timetableApi.js'
import '../../styles/timetable.css'

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

function candidateKey(candidate) {
  return `${candidate.generation_group_id}:${candidate.candidate_signature}`
}

function formatDate(value) {
  if (!value) return 'Date unavailable'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? 'Date unavailable' : date.toLocaleString()
}

function CandidateEntries({ entries }) {
  const sorted = [...entries].sort((first, second) =>
    Number(first.day_of_week) - Number(second.day_of_week)
    || Number(first.period_number) - Number(second.period_number)
    || String(first.section_name).localeCompare(String(second.section_name)),
  )
  return <div className="table-wrap">
    <table className="faculty-review-table">
      <thead><tr><th>Section</th><th>Day</th><th>Class number</th><th>Subject / activity</th><th>Faculty</th><th>Room</th></tr></thead>
      <tbody>{sorted.map((entry, index) => <tr key={`${entry.section_id}-${entry.day_of_week}-${entry.period_number}-${index}`}>
        <td>{entry.section_name || 'Section'}</td>
        <td>{DAYS[Number(entry.day_of_week) - 1] || `Day ${entry.day_of_week}`}</td>
        <td>{entry.period_count > 1 ? `Class ${entry.period_number}–Class ${Number(entry.period_number) + Number(entry.period_count) - 1}` : `Class ${entry.period_number}`}</td>
        <td>{entry.subject_name || '—'}</td><td>{entry.faculty_name || '—'}</td><td>{entry.room_name || entry.room_code || '—'}</td>
      </tr>)}</tbody>
    </table>
  </div>
}

function FeedbackRecord({ feedback }) {
  const reviewer = feedback.reviewer_type === 'faculty' && feedback.reviewer_name
    ? `${feedback.reviewer_name}${feedback.reviewer_employee_code ? ` (${feedback.reviewer_employee_code})` : ''}`
    : 'Administrator'
  const categories = Object.entries(feedback.categories ?? {})

  return <article className="timetable-feedback-history-row">
    <div className="section-heading">
      <div><h3>{reviewer}</h3><p>{feedback.reviewer_type} · Auth user {feedback.reviewer_auth_user_id}</p></div>
      <div className="timetable-feedback-rating" aria-label={`Rating ${feedback.rating} out of 5`}>
        <strong>{feedback.rating}/5</strong><span>Submitted {formatDate(feedback.submitted_at)}</span>
      </div>
    </div>
    {categories.length > 0 && <dl className="timetable-feedback-history-categories">
      {categories.map(([name, value]) => <div key={name}><dt>{name.replaceAll('_', ' ')}</dt><dd>{String(value)}</dd></div>)}
    </dl>}
    <p className="timetable-feedback-history-comments"><strong>Comments</strong><br />{feedback.comments || 'No comments submitted.'}</p>
  </article>
}

export default function AdminFeedbackPage() {
  const [history, setHistory] = useState({ branches: [], candidates: [], feedback: [] })
  const [branchId, setBranchId] = useState('')
  const [selectedCandidateKey, setSelectedCandidateKey] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    getAdministratorFeedbackHistory()
      .then((result) => { if (!cancelled) setHistory(result) })
      .catch((reason) => { if (!cancelled) setError(reason.message || 'Feedback history could not be loaded.') })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [])

  const candidates = useMemo(() => history.candidates.filter((candidate) => !branchId || candidate.branch_id === branchId), [history.candidates, branchId])
  const filteredCandidates = useMemo(() => candidates.filter((candidate) => !selectedCandidateKey || candidateKey(candidate) === selectedCandidateKey), [candidates, selectedCandidateKey])
  const feedbackByCandidate = useMemo(() => {
    const grouped = new Map()
    for (const row of history.feedback) {
      const key = `${row.generation_group_id}:${row.candidate_signature}`
      if (!grouped.has(key)) grouped.set(key, [])
      grouped.get(key).push(row)
    }
    return grouped
  }, [history.feedback])

  function changeBranch(value) {
    setBranchId(value)
    setSelectedCandidateKey('')
  }

  return <main className="faculty-review-page admin-feedback-page">
    <header className="faculty-review-heading">
      <p className="eyebrow">Administrator workspace</p>
      <h1>Feedback history</h1>
      <p className="page-subtitle">Read-only feedback submitted by administrators and faculty on generated timetable candidates.</p>
    </header>

    <section className="faculty-review-card admin-feedback-filters" aria-label="Feedback filters">
      <label>Branch
        <select value={branchId} onChange={(event) => changeBranch(event.target.value)} disabled={loading}>
          <option value="">All branches</option>
          {history.branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.code ? `${branch.code} · ` : ''}{branch.name}</option>)}
        </select>
      </label>
      <label>Candidate
        <select value={selectedCandidateKey} onChange={(event) => setSelectedCandidateKey(event.target.value)} disabled={loading || candidates.length === 0}>
          <option value="">All candidates</option>
          {candidates.map((candidate) => <option key={candidateKey(candidate)} value={candidateKey(candidate)}>
            {candidate.branch_code ? `${candidate.branch_code} · ` : ''}{formatDate(candidate.created_at)} · {candidate.entries.length} entries
          </option>)}
        </select>
      </label>
    </section>

    {error && <p className="faculty-review-message error" role="alert">{error}</p>}
    {loading && <p className="faculty-review-message" role="status">Loading feedback history…</p>}
    {!loading && !error && filteredCandidates.length === 0 && <p className="faculty-review-message" role="status">No submitted feedback matches these filters.</p>}
    {!error && filteredCandidates.length > 0 && <section className="faculty-review-list" aria-label="Feedback history">
      {filteredCandidates.map((candidate) => {
        const feedbackRows = feedbackByCandidate.get(candidateKey(candidate)) ?? []
        return <article className="faculty-review-card admin-feedback-candidate" key={candidateKey(candidate)}>
          <div className="section-heading"><div><h2>Timetable candidate</h2>
            <p>{candidate.branch_name} · Generated {formatDate(candidate.created_at)} · Candidate {candidate.candidate_signature}</p>
          </div><span className="faculty-review-entry-count">{feedbackRows.length} feedback {feedbackRows.length === 1 ? 'record' : 'records'}</span></div>
          {candidate.entries.length > 0
            ? <CandidateEntries entries={candidate.entries} />
            : <p className="faculty-review-message">Candidate preview details are unavailable for this historical record.</p>}
          <div className="admin-feedback-records">{feedbackRows.map((row) => <FeedbackRecord key={row.id} feedback={row} />)}</div>
        </article>
      })}
    </section>}
  </main>
}
