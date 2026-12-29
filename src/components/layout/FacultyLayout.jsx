import { useState } from 'react'
import { NavLink, Outlet, useNavigate } from 'react-router-dom'
import { useAuth } from '../../context/AuthContext.jsx'
import { BrandLockup } from '../BrandLockup.jsx'
import { BRAND_SUBTITLE } from '../../branding.js'
import { SidebarIcon } from './SidebarIcon.jsx'

export default function FacultyLayout() {
  const { user, logout } = useAuth()
  const navigate = useNavigate()
  const [mobileOpen, setMobileOpen] = useState(false)

  async function handleLogout() {
    try { await logout() } finally { navigate('/login', { replace: true }) }
  }

  return <div className={`workspace-shell faculty-workspace-shell ${mobileOpen ? 'mobile-sidebar-open' : ''}`}>
    {mobileOpen && <button className="sidebar-backdrop" aria-label="Close navigation" onClick={() => setMobileOpen(false)} />}
    <aside className="workspace-sidebar faculty-sidebar" aria-label="Faculty navigation">
      <NavLink className="sidebar-brand" to="/faculty-review" onClick={() => setMobileOpen(false)}><BrandLockup className="sidebar-brand-lockup" /></NavLink>
      <div className="sidebar-caption">FACULTY PORTAL</div>
      <nav className="sidebar-navigation">
        <section className="sidebar-nav-group"><div className="sidebar-group-title">MY WORKSPACE</div>
          <NavLink to="/faculty-review" aria-label="My timetable reviews" title="My timetable reviews" onClick={() => setMobileOpen(false)} className={({ isActive }) => `sidebar-link ${isActive ? 'active' : ''}`}>
            <span className="sidebar-link-icon"><SidebarIcon name="calendarCheck" /></span>
            <span className="sidebar-link-label">My timetable reviews</span>
          </NavLink>
        </section>
      </nav>
      <div className="sidebar-footer"><span className="sidebar-footer-dot" /><span className="sidebar-footer-label">Faculty workspace</span></div>
    </aside>
    <div className="workspace-main">
      <header className="workspace-topbar">
        <div className="topbar-leading"><button className="mobile-menu-button" type="button" aria-label="Open navigation" onClick={() => setMobileOpen(true)}>☰</button><div><div className="topbar-eyebrow">{BRAND_SUBTITLE}</div><h1 className="topbar-title">My timetable reviews</h1></div></div>
        <div className="topbar-actions"><div className="topbar-account"><span className="account-avatar">{(user?.email || 'F').charAt(0).toUpperCase()}</span><span className="topbar-account-email">{user?.email}</span></div><span className="account-role">Faculty</span><button className="topbar-logout" type="button" onClick={handleLogout}>Log out</button></div>
      </header>
      <main className="workspace-content"><Outlet /></main>
    </div>
  </div>
}
