import { useState } from 'react'
import { Navigate, useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../../context/AuthContext.jsx'
import { BrandLockup } from '../../components/BrandLockup.jsx'

function LoginPage() {
  const { isAuthenticated, isLoading, login, role } = useAuth()
  const location = useLocation()
  const navigate = useNavigate()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)

  if (isLoading) {
    return <main className="auth-page"><section className="auth-card auth-loading-card"><BrandLockup className="auth-brand-lockup" /><p role="status">Checking session…</p></section></main>
  }

  if (isAuthenticated) {
    return <Navigate to={role === 'faculty' ? '/faculty-review' : '/dashboard'} replace />
  }

  async function handleSubmit(event) {
    event.preventDefault()
    setError('')
    setIsSubmitting(true)

    try {
      const signedInRole = await login({ email, password })
      const destination = location.state?.from?.pathname || (signedInRole === 'faculty' ? '/faculty-review' : '/dashboard')
      navigate(destination, { replace: true })
    } catch (loginError) {
      setError(loginError.message)
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <main className="auth-page">
      <section className="auth-card" aria-labelledby="login-title">
        <BrandLockup className="auth-brand-lockup" />
        <h1 id="login-title">Sign in</h1>
        <p className="auth-description">Sign in with your administrator account or your mapped faculty account.</p>
        <form className="auth-form" onSubmit={handleSubmit}>
          <label htmlFor="email">Email</label>
          <input id="email" name="email" type="email" autoComplete="username" value={email}
            onChange={(event) => setEmail(event.target.value)} required />
          <label htmlFor="password">Password</label>
          <input id="password" name="password" type="password" autoComplete="current-password"
            value={password} onChange={(event) => setPassword(event.target.value)} required />
          {error && <p className="auth-error" role="alert">{error}</p>}
          <button className="primary-button" type="submit" disabled={isSubmitting}>
            {isSubmitting ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
      </section>
    </main>
  )
}

export default LoginPage
