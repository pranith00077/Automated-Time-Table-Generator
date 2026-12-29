import { useEffect, useState } from 'react'
import { getFacultyFeedbackCandidates, submitFacultyTimetableFeedback } from '../../services/timetableApi.js'
import {
  createTimetableFeedbackPayload,
  getTimetableFeedbackErrorMessage,
  getTimetableFeedbackKey,
  TIMETABLE_FEEDBACK_CATEGORIES,
} from '../../utils/timetableFeedback.js'
import '../../styles/timetable.css'

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

function FacultyCandidateCard({ candidate }) {
  const [rating, setRating] = useState('')
  const [categories, setCategories] = useState({})
  const [comments, setComments] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [message, setMessage] = useState(null)
  const key = getTimetableFeedbackKey(candidate)

  async function submit(event) {
    event.preventDefault()
    if (submitted || isSubmitting || !key) return
    setIsSubmitting(true)
    setMessage(null)
    try {
      await submitFacultyTimetableFeedback(createTimetableFeedbackPayload(candidate, {
        rating: Number(rating), categories, comments,
      }))
      setSubmitted(true)
      setMessage({ type: 'success', text: 'Faculty feedback submitted. Thank you.' })
    } catch (error) {
      const text = getTimetableFeedbackErrorMessage(error)
      if (error.status === 409) setSubmitted(true)
      setMessage({ type: error.status === 409 ? 'notice' : 'error', text })
    } finally {
      setIsSubmitting(false)
    }
  }

  const entries = [...candidate.entries].sort((first, second) =>
    Number(first.day_of_week) - Number(second.day_of_week)
    || Number(first.period_number) - Number(second.period_number)
    || String(first.section_name).localeCompare(String(second.section_name)),
  )

  return <article className="faculty-review-card">
    <div className="section-heading">
      <div><h2>Generated candidate</h2><p>Generated {candidate.created_at ? new Date(candidate.created_at).toLocaleString() : 'time unavailable'}</p></div>
      <span className="faculty-review-entry-count">{entries.length} scheduled entries</span>
    </div>
    <div className="table-wrap">
      <table className="faculty-review-table">
        <thead><tr><th>Section</th><th>Day</th><th>Class number</th><th>Subject / activity</th><th>Faculty</th><th>Room</th></tr></thead>
        <tbody>{entries.map((entry, index) => <tr key={`${entry.section_id}-${entry.day_of_week}-${entry.period_number}-${index}`}>
          <td>{entry.section_name || 'Section'}</td>
          <td>{DAYS[Number(entry.day_of_week) - 1] || `Day ${entry.day_of_week}`}</td>
          <td>{entry.period_count > 1 ? `Class ${entry.period_number}–Class ${Number(entry.period_number) + Number(entry.period_count) - 1}` : `Class ${entry.period_number}`}</td>
          <td>{entry.subject_name}</td>
          <td>{entry.faculty_name || '—'}</td>
          <td>{entry.room_name || entry.room_code || '—'}</td>
        </tr>)}</tbody>
      </table>
    </div>
    <form className="faculty-review-form" onSubmit={submit}>
      <label className="timetable-feedback-field">Overall rating
        <select value={rating} onChange={(event) => setRating(event.target.value)} required disabled={submitted || isSubmitting}>
          <option value="">Choose a rating</option>
          {[1, 2, 3, 4, 5].map((value) => <option key={value} value={value}>{value} {value === 1 ? 'star' : 'stars'}</option>)}
        </select>
      </label>
      <div className="timetable-feedback-categories" aria-label="Structured feedback categories">
        {TIMETABLE_FEEDBACK_CATEGORIES.map((category) => <label className="timetable-feedback-field" key={category.key}>
          {category.label}
          <select value={categories[category.key] ?? ''} onChange={(event) => setCategories((current) => ({ ...current, [category.key]: event.target.value }))} disabled={submitted || isSubmitting}>
            <option value="">Not rated</option>
            {category.options.map((option) => <option key={option} value={option}>{option[0].toUpperCase() + option.slice(1)}</option>)}
          </select>
        </label>)}
      </div>
      <label className="timetable-feedback-field">Comments (optional)
        <textarea value={comments} onChange={(event) => setComments(event.target.value)} maxLength={4000} rows={3} disabled={submitted || isSubmitting} />
      </label>
      <div className="timetable-feedback-actions">
        <button className="primary-button" type="submit" disabled={submitted || isSubmitting || !rating}>
          {isSubmitting ? 'Submitting feedback…' : submitted ? 'Feedback submitted' : 'Submit faculty feedback'}
        </button>
        {message && <p className={`timetable-feedback-message ${message.type}`} role={message.type === 'error' ? 'alert' : 'status'}>{message.text}</p>}
      </div>
    </form>
  </article>
}

export default function FacultyFeedbackPage() {
  const [candidates, setCandidates] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    getFacultyFeedbackCandidates()
      .then((result) => { if (!cancelled) setCandidates(result) })
      .catch((reason) => {
        if (cancelled) return
        setError(reason.status === 403
          ? 'Access denied. This account does not have a verified faculty mapping.'
          : reason.message || 'Generated timetable candidates could not be loaded.')
      })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [])

  return <main className="faculty-review-page">
    <header className="faculty-review-heading">
      <p className="eyebrow">Faculty workspace</p>
      <h1>Timetable candidate reviews</h1>
      <p className="page-subtitle">Review complete generated timetables that include your mapped faculty account and submit your feedback.</p>
    </header>
    {error && <p className="faculty-review-message error" role="alert">{error}</p>}
    {loading && <p className="faculty-review-message" role="status">Loading candidates…</p>}
    {!loading && !error && candidates.length === 0 && <p className="faculty-review-message" role="status">No generated timetable candidates involving your faculty account are available for review.</p>}
    {!error && candidates.length > 0 && <section className="faculty-review-list" aria-label="Generated timetable candidates">
      {candidates.map((candidate) => <FacultyCandidateCard key={getTimetableFeedbackKey(candidate)} candidate={candidate} />)}
    </section>}
  </main>
}
