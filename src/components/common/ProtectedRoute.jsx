import { Navigate, Outlet, useLocation } from 'react-router-dom'
import { useAuth } from '../../context/AuthContext.jsx'

function ProtectedRoute({ role }) {
  const { isAuthenticated, isLoading, role: currentRole } = useAuth()
  const location = useLocation()

  if (isLoading) {
    return <main className="auth-page"><p role="status">Checking session…</p></main>
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace state={{ from: location }} />
  }

  if (role && currentRole !== role) {
    return <Navigate to={currentRole === 'faculty' ? '/faculty-review' : '/dashboard'} replace />
  }

  return <Outlet />
}

export default ProtectedRoute
