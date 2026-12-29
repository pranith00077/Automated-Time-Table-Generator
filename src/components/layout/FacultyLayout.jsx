import { NavLink, Outlet, useNavigate } from 'react-router-dom'
import { useAuth } from '../../context/AuthContext.jsx'

export default function FacultyLayout() {
  const { user, logout } = useAuth()
  const navigate = useNavigate()

  async function handleLogout() {
    try { await logout() } finally { navigate('/login', { replace: true }) }
  }

  return <div className="workspace-shell faculty-workspace-shell">
    <aside className="workspace-sidebar faculty-sidebar" aria-label="Faculty navigation">
      <NavLink className="sidebar-brand" to="/faculty-review"><span className="brand-mark">CT</span><span className="sidebar-brand-text">Campus<span>Planner</span></span></NavLink>
      <div className="sidebar-caption">FACULTY PORTAL</div>
      <nav className="sidebar-navigation">
        <section className="sidebar-nav-group"><div className="sidebar-group-title">MY WORKSPACE</div>
          <NavLink to="/faculty-review" className={({ isActive }) => `sidebar-link ${isActive ? 'active' : ''}`}><span className="sidebar-link-icon">▥</span><span className="sidebar-link-label">My timetable reviews</span></NavLink>
        </section>
      </nav>
      <div className="sidebar-footer"><span className="sidebar-footer-dot" /><span className="sidebar-footer-label">Faculty workspace</span></div>
    </aside>
    <div className="workspace-main">
      <header className="workspace-topbar">
        <div><div className="topbar-eyebrow">COLLEGE TIMETABLE GENERATOR</div><h1 className="topbar-title">My timetable reviews</h1></div>
        <div className="topbar-actions"><div className="topbar-account"><span className="account-avatar">{(user?.email || 'F').charAt(0).toUpperCase()}</span><span className="topbar-account-email">{user?.email}</span></div><span className="account-role">Faculty</span><button className="topbar-logout" type="button" onClick={handleLogout}>Log out</button></div>
      </header>
      <main className="workspace-content"><Outlet /></main>
    </div>
  </div>
}
