import { NavLink, Outlet, useNavigate } from 'react-router-dom'
import { useAuth } from '../../context/AuthContext.jsx'
import { BranchProvider, useBranch } from '../../context/BranchContext.jsx'

const navigationItems = [
  ['Dashboard', '/dashboard'],
  ['Academic', '/academic'],
  ['Faculty', '/faculty'],
  ['Faculty logins', '/faculty-identities'],
  ['Faculty Timetable', '/faculty-timetable'],
  ['Feedback', '/feedback'],
  ['Subjects', '/subjects'],
  ['Classroom Management', '/classrooms'],
  ['Timetable', '/timetable'],
  ['Saved Timetables', '/saved-timetables'],
]

function AdminLayoutContent() {
  const { logout, user } = useAuth()
  const { branches, selectedBranchId, setSelectedBranchId, loading, error } = useBranch()
  const navigate = useNavigate()

  async function handleLogout() {
    try {
      await logout()
    } finally {
      navigate('/login', { replace: true })
    }
  }

  return (
    <div className="app-shell">
      <header className="app-header">
        <NavLink className="brand" to="/dashboard">College Timetable Generator</NavLink>
        <div className="branch-selector">
          <label htmlFor="admin-branch-selector">Branch</label>
          <select
            id="admin-branch-selector"
            value={selectedBranchId ?? ''}
            onChange={(event) => setSelectedBranchId(event.target.value)}
            disabled={loading || branches.length === 0}
            aria-describedby={error ? 'admin-branch-error' : undefined}
          >
            {loading ? <option value="">Loading branches…</option>
              : branches.length === 0 ? <option value="">No branches available</option>
                : branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.code} — {branch.name}</option>)}
          </select>
          {error && <span className="branch-selector-error" id="admin-branch-error" role="alert">{error}</span>}
        </div>
        <nav className="app-nav" aria-label="Main navigation">
          {navigationItems.map(([label, path]) => (
            <NavLink key={path} to={path}
              className={({ isActive }) => isActive ? 'nav-link active' : 'nav-link'}>
              {label}
            </NavLink>
          ))}
        </nav>
        <div className="account-actions">
          <span className="account-email">{user?.email}</span>
          <button className="secondary-button" type="button" onClick={handleLogout}>Log out</button>
        </div>
      </header>
      <Outlet />
    </div>
  )
}

function AdminLayout() {
  return <BranchProvider><AdminLayoutContent /></BranchProvider>
}

export default AdminLayout
