import { NavLink, Outlet, useNavigate } from 'react-router-dom'
import { useAuth } from '../../context/AuthContext.jsx'

export default function FacultyLayout() {
  const { user, logout } = useAuth()
  const navigate = useNavigate()

  async function handleLogout() {
    try {
      await logout()
    } finally {
      navigate('/login', { replace: true })
    }
  }

  return <div className="app-shell">
    <header className="app-header">
      <NavLink className="brand" to="/faculty-review">College Timetable Generator</NavLink>
      <nav className="app-nav" aria-label="Faculty navigation">
        <NavLink to="/faculty-review" className={({ isActive }) => isActive ? 'nav-link active' : 'nav-link'}>My timetable reviews</NavLink>
      </nav>
      <div className="account-actions">
        <span className="account-email">{user?.email}</span>
        <span className="account-role">Faculty</span>
        <button className="secondary-button" type="button" onClick={handleLogout}>Log out</button>
      </div>
    </header>
    <Outlet />
  </div>
}
