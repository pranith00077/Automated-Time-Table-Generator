import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { getDashboardSummary } from '../../services/timetableApi.js'
import './dashboard.css'

const quickActions = [
  { label: 'Generate Timetable', description: 'Build and review a valid schedule', path: '/timetable', icon: '↗', tone: 'blue' },
  { label: 'Manage Faculty', description: 'Faculty records and branch eligibility', path: '/faculty', icon: '◎', tone: 'violet' },
  { label: 'Manage Subjects', description: 'Courses and scheduling requirements', path: '/subjects', icon: '▤', tone: 'teal' },
  { label: 'Academic Setup', description: 'Years, sections and teaching periods', path: '/academic', icon: '◷', tone: 'amber' },
  { label: 'View Feedback', description: 'Read administrator and faculty reviews', path: '/feedback', icon: '✳', tone: 'rose' },
  { label: 'Saved Timetables', description: 'Open, edit and export saved schedules', path: '/saved-timetables', icon: '▣', tone: 'slate' },
]

const statisticCards = [
  ['faculty', 'Total faculty', 'People available across configured branches', '◎', 'violet'],
  ['subjects', 'Total subjects', 'Subjects in the academic catalogue', '▤', 'teal'],
  ['sections', 'Total sections', 'Sections configured for scheduling', '▦', 'blue'],
  ['classrooms', 'Total classrooms', 'Rooms available to timetable planning', '⌂', 'amber'],
  ['saved_timetables', 'Saved timetables', 'Schedule versions saved by administrators', '▣', 'slate'],
  ['feedback_submissions', 'Feedback submissions', 'Reviews submitted by administrators and faculty', '✳', 'rose'],
]

function formatDate(value) {
  if (!value) return 'Date unavailable'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? 'Date unavailable' : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date)
}

function ActivityPanel({ title, actionLabel, actionPath, items, emptyText, children }) {
  return <section className="dashboard-panel dashboard-activity-panel">
    <div className="dashboard-panel-heading"><h2>{title}</h2><Link to={actionPath}>{actionLabel}<span aria-hidden="true"> →</span></Link></div>
    {!items?.length ? <p className="dashboard-empty">{emptyText}</p> : <ul className="dashboard-activity-list">{items.map((item) => <li key={item.id}>{children(item)}</li>)}</ul>}
  </section>
}

export default function DashboardPage() {
  const [summary, setSummary] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let current = true
    getDashboardSummary().then((data) => {
      if (current) setSummary(data)
    }).catch((reason) => {
      if (current) setError(reason.message || 'Dashboard information could not be loaded.')
    }).finally(() => {
      if (current) setLoading(false)
    })
    return () => { current = false }
  }, [reload])

  function retrySummary() {
    setLoading(true)
    setError('')
    setReload((value) => value + 1)
  }

  return <main className="dashboard-page">
    <section className="dashboard-welcome">
      <div>
        <p className="eyebrow">Administration</p>
        <h1>College overview</h1>
        <p className="dashboard-subtitle">A clear view of your academic resources, schedules and feedback.</p>
      </div>
      <Link className="dashboard-primary-link" to="/timetable"><span aria-hidden="true">＋</span> Generate a timetable</Link>
    </section>

    {error && <section className="dashboard-error" role="alert">
      <div><strong>Dashboard data is unavailable</strong><p>{error}</p></div>
      <button className="secondary-button" type="button" onClick={retrySummary}>Try again</button>
    </section>}

    <section className="dashboard-stat-grid" aria-label="College statistics" aria-busy={loading}>
      {statisticCards.map(([key, title, description, icon, tone]) => <article className={`dashboard-stat-card tone-${tone}`} key={key}>
        <div className="dashboard-stat-top"><span className="dashboard-stat-icon" aria-hidden="true">{icon}</span><span className="dashboard-stat-label">{title}</span></div>
        <strong className="dashboard-stat-value">{loading ? '—' : (summary?.stats?.[key] ?? '—')}</strong>
        <span className="dashboard-stat-description">{description}</span>
      </article>)}
    </section>

    <section className="dashboard-section">
      <div className="dashboard-section-heading"><div><p className="eyebrow">Get things done</p><h2>Quick actions</h2></div></div>
      <div className="dashboard-action-grid">{quickActions.map((item) => <Link className="dashboard-action-card" to={item.path} key={item.path}>
        <span className={`dashboard-action-icon tone-${item.tone}`} aria-hidden="true">{item.icon}</span>
        <span className="dashboard-action-copy"><strong>{item.label}</strong><small>{item.description}</small></span>
        <span className="dashboard-action-arrow" aria-hidden="true">→</span>
      </Link>)}</div>
    </section>

    <section className="dashboard-section dashboard-activity-section">
      <div className="dashboard-section-heading"><div><p className="eyebrow">Latest updates</p><h2>Recent activity</h2></div></div>
      <div className="dashboard-activity-grid">
        <ActivityPanel title="Generated previews" actionLabel="Generate" actionPath="/timetable" items={summary?.recent?.generated} emptyText={loading ? 'Loading recent previews…' : 'No generated previews yet.'}>
          {(item) => <><span className="activity-mark tone-blue" aria-hidden="true">↗</span><div><strong>Timetable preview</strong><small>{formatDate(item.created_at)}</small></div></>}
        </ActivityPanel>
        <ActivityPanel title="Saved timetables" actionLabel="View all" actionPath="/saved-timetables" items={summary?.recent?.saved} emptyText={loading ? 'Loading saved timetables…' : 'No saved timetables yet.'}>
          {(item) => <><span className="activity-mark tone-teal" aria-hidden="true">▣</span><div><strong>{item.name}</strong><small>{formatDate(item.created_at)}{item.status ? ` · ${item.status}` : ''}</small></div></>}
        </ActivityPanel>
        <ActivityPanel title="Feedback submissions" actionLabel="View feedback" actionPath="/feedback" items={summary?.recent?.feedback} emptyText={loading ? 'Loading feedback…' : 'No feedback submissions yet.'}>
          {(item) => <><span className="activity-mark tone-rose" aria-hidden="true">✳</span><div><strong>{item.reviewer_type === 'faculty' ? 'Faculty review' : 'Administrator review'} · {item.rating}/5</strong><small>{formatDate(item.submitted_at)}</small></div></>}
        </ActivityPanel>
      </div>
    </section>

    <section className="dashboard-lower-grid">
      <section className="dashboard-panel dashboard-branches-panel">
        <div className="dashboard-panel-heading"><div><p className="eyebrow">Academic structure</p><h2>Branch overview</h2></div><Link to="/academic">Academic setup<span aria-hidden="true"> →</span></Link></div>
        {loading ? <p className="dashboard-empty">Loading configured branches…</p> : !summary?.branches?.length ? <p className="dashboard-empty">No branches have been configured yet.</p> : <div className="dashboard-branch-list">
          {summary.branches.map((branch) => <article className="dashboard-branch-row" key={branch.id}>
            <div className="dashboard-branch-name"><span className="branch-code">{branch.code || '—'}</span><div><strong>{branch.name}</strong><small>{branch.code || 'Configured branch'}</small></div></div>
            <div className="dashboard-branch-counts"><span><strong>{branch.sections}</strong> sections</span><span><strong>{branch.subjects}</strong> subjects</span><span><strong>{branch.faculty}</strong> faculty</span></div>
          </article>)}
        </div>}
      </section>

      <section className="dashboard-panel dashboard-ml-panel">
        <div className="dashboard-panel-heading"><div><p className="eyebrow">Candidate ranking</p><h2>ML status</h2></div></div>
        {loading ? <p className="dashboard-empty">Checking ranking status…</p> : <>
          <div className={`dashboard-ml-status ${summary?.ml?.active ? 'is-active' : 'is-fallback'}`}><span className="dashboard-ml-dot" aria-hidden="true" /><strong>{summary?.ml?.label || 'Rule-based ranking'}</strong></div>
          <p className="dashboard-ml-copy">{summary?.ml?.active ? 'Validated timetable candidates are currently ranked with the feedback-trained model.' : 'The rule-based ranking baseline is in use. Feedback training runs during timetable generation after the data threshold is met.'}</p>
          <div className="dashboard-ml-metrics"><div><strong>{summary?.ml?.distinct_reviewed_candidates ?? 0}</strong><span>distinct reviewed candidates</span></div><div><strong>{summary?.ml?.minimum_candidates ?? 30}</strong><span>minimum to evaluate</span></div></div>
          {summary?.ml?.evaluated_at && <p className="dashboard-ml-updated">Last evaluated {formatDate(summary.ml.evaluated_at)}</p>}
        </>}
      </section>
    </section>
  </main>
}
