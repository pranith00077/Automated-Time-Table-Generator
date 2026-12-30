import { useState } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../../context/AuthContext.jsx'
import { BranchProvider, useBranch } from '../../context/BranchContext.jsx'
import { BrandLockup } from '../BrandLockup.jsx'
import { BRAND_SUBTITLE } from '../../branding.js'

const navigationGroups = [
  { title: 'OVERVIEW', items: [['Dashboard', '/dashboard', '▦']] },
  { title: 'ACADEMIC SETUP', items: [
    ['Academic Setup', '/academic', '⌂'],
    ['Faculty', '/faculty', '♙'],
    ['Faculty Logins', '/faculty-identities', '♧'],
    ['Subjects', '/subjects', '▤'],
    ['Classrooms', '/classrooms', '▣'],
  ] },
  { title: 'TIMETABLE', items: [
    ['Faculty Timetable', '/faculty-timetable', '▥'],
    ['Generate Timetable', '/timetable', '◷'],
    ['Saved Timetables', '/saved-timetables', '▣'],
  ] },
  { title: 'REVIEW', items: [['Feedback', '/feedback', '✳']] },
]

const pageTitles = Object.fromEntries(navigationGroups.flatMap(group => group.items.map(([label, path]) => [path, label])))

const sidebarIconContent = {
  Dashboard: <><rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/></>,
  'Academic Setup': <><path d="M3 9.5 12 4l9 5.5-9 5.5-9-5.5Z"/><path d="M6 11.5v4c3.8 2.7 8.2 2.7 12 0v-4M21 9.5v6"/></>,
  Faculty: <><circle cx="9" cy="8" r="3.2"/><path d="M3.5 19c.5-3.2 2.4-4.8 5.5-4.8s5 1.6 5.5 4.8M16 5.2a3 3 0 0 1 0 5.7M17 14.5c2.1.5 3.3 1.9 3.6 4.5"/></>,
  'Faculty Logins': <><rect x="3.5" y="4" width="17" height="16" rx="2.5"/><circle cx="9" cy="10" r="2.2"/><path d="M5.8 16c.4-1.6 1.5-2.4 3.2-2.4s2.8.8 3.2 2.4M14.5 9h3M14.5 13h3M14.5 17h2"/></>,
  Subjects: <><path d="M5 4.5h11a3 3 0 0 1 3 3v12H8a3 3 0 0 1-3-3v-12Z"/><path d="M5 4.5v12a3 3 0 0 0 3 3M9 9h6M9 13h6"/></>,
  Classrooms: <><path d="M4 20V6l8-3 8 3v14M2.5 20h19"/><path d="M8 8h2M14 8h2M8 12h2M14 12h2M10 20v-4h4v4"/></>,
  'Faculty Timetable': <><rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M7.5 3.5v3M16.5 3.5v3M3.5 9h17M7.5 12.5h3M13.5 12.5h3M7.5 16h3"/></>,
  'Generate Timetable': <><rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M7.5 3.5v3M16.5 3.5v3M3.5 9h17M7.5 12.5h3M13.5 12.5h3M7.5 16h3M13.5 16h3"/></>,
  'Saved Timetables': <><path d="M5 4h14a2 2 0 0 1 2 2v14H3V6a2 2 0 0 1 2-2Z"/><path d="M8 4v5h8V4M7.5 14h9M7.5 17h6"/></>,
  Feedback: <><path d="M20 11.5a7.5 7.5 0 0 1-7.8 7.5 8 8 0 0 1-3.2-.7L4 20l1.4-4A7.2 7.2 0 0 1 4 11.5 7.5 7.5 0 0 1 12 4a7.5 7.5 0 0 1 8 7.5Z"/><path d="M8.5 11h.1M12 11h.1M15.5 11h.1"/></>,
}

function SidebarIcon({ name }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{sidebarIconContent[name]}</svg>
}

function AdminLayoutContent() {
  const { logout, user } = useAuth()
  const { branches, selectedBranchId, setSelectedBranchId, loading, error } = useBranch()
  const navigate = useNavigate()
  const location = useLocation()
  const [collapsed, setCollapsed] = useState(false)
  const [mobileOpen, setMobileOpen] = useState(false)

  async function handleLogout() {
    try { await logout() } finally { navigate('/login', { replace: true }) }
  }

  return (
    <div className={`workspace-shell ${collapsed ? 'sidebar-collapsed' : ''} ${mobileOpen ? 'mobile-sidebar-open' : ''}`}>
      {mobileOpen && <button className="sidebar-backdrop" aria-label="Close navigation" onClick={() => setMobileOpen(false)} />}
      <aside className="workspace-sidebar" aria-label="Main navigation">
        <div className="sidebar-brand-row">
          <NavLink className="sidebar-brand" to="/dashboard" onClick={() => setMobileOpen(false)}>
            <BrandLockup className="sidebar-brand-lockup" />
          </NavLink>
          <button className="sidebar-collapse-button" type="button" onClick={() => setCollapsed(value => !value)} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}>{collapsed ? '›' : '‹'}</button>
        </div>
        <div className="sidebar-caption">WORKSPACE</div>
        <nav className="sidebar-navigation">
          {navigationGroups.map(group => (
            <section className="sidebar-nav-group" key={group.title}>
              <div className="sidebar-group-title">{group.title}</div>
              {group.items.map(([label, path]) => (
                <NavLink key={path} to={path} title={collapsed ? label : undefined}
                  onClick={() => setMobileOpen(false)}
                  className={({ isActive }) => `sidebar-link ${isActive ? 'active' : ''}`}>
                  <span className="sidebar-link-icon"><SidebarIcon name={label} /></span><span className="sidebar-link-label">{label}</span>
                </NavLink>
              ))}
            </section>
          ))}
        </nav>
        <div className="sidebar-footer"><span className="sidebar-footer-dot" /><span className="sidebar-footer-label">Timetable workspace</span></div>
      </aside>

      <div className="workspace-main">
        <header className="workspace-topbar">
          <div className="topbar-leading">
            <button className="mobile-menu-button" type="button" aria-label="Open navigation" onClick={() => setMobileOpen(true)}>☰</button>
            <div><div className="topbar-eyebrow">{BRAND_SUBTITLE}</div><h1 className="topbar-title">{pageTitles[location.pathname] || 'Workspace'}</h1></div>
          </div>
          <div className="topbar-actions">
            <div className="branch-selector topbar-branch-selector">
              <label htmlFor="admin-branch-selector">ACTIVE BRANCH</label>
              <select id="admin-branch-selector" value={selectedBranchId ?? ''} onChange={event => setSelectedBranchId(event.target.value)} disabled={loading || branches.length === 0} aria-describedby={error ? 'admin-branch-error' : undefined}>
                {loading ? <option value="">Loading branches…</option> : branches.length === 0 ? <option value="">No branches available</option> : branches.map(branch => <option key={branch.id} value={branch.id}>{branch.code} — {branch.name}</option>)}
              </select>
              {error && <span className="branch-selector-error" id="admin-branch-error" role="alert">{error}</span>}
            </div>
            <div className="topbar-account"><span className="account-avatar">{(user?.email || 'A').charAt(0).toUpperCase()}</span><span className="topbar-account-email">{user?.email || 'Administrator'}</span></div>
            <button className="topbar-logout" type="button" onClick={handleLogout}>Log out</button>
          </div>
        </header>
        <main className="workspace-content"><Outlet /></main>
      </div>
    </div>
  )
}

export default function AdminLayout() {
  return <BranchProvider><AdminLayoutContent /></BranchProvider>
}
