import { useState } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../../context/AuthContext.jsx'
import { BranchProvider, useBranch } from '../../context/BranchContext.jsx'
import { BrandLockup } from '../BrandLockup.jsx'
import { BRAND_SUBTITLE } from '../../branding.js'
import { SidebarIcon } from './SidebarIcon.jsx'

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
const sidebarIconByPath = {
  '/dashboard': 'dashboard',
  '/academic': 'academic',
  '/faculty': 'faculty',
  '/faculty-identities': 'logins',
  '/subjects': 'subjects',
  '/classrooms': 'classrooms',
  '/faculty-timetable': 'calendar',
  '/timetable': 'calendarPlus',
  '/saved-timetables': 'versions',
  '/feedback': 'feedback',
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
                  <span className="sidebar-link-icon"><SidebarIcon name={sidebarIconByPath[path]} /></span><span className="sidebar-link-label">{label}</span>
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
