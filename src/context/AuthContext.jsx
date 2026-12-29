import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { supabase } from '../services/supabase.js'
import { getVerifiedApplicationIdentity } from '../services/authApi.js'

const AuthContext = createContext(null)
const UNAUTHORIZED_MESSAGE = 'This account is not authorized. Faculty accounts must be linked to a faculty record by an administrator.'

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null)
  const [role, setRole] = useState(null)
  const [facultyId, setFacultyId] = useState(null)
  const [isLoading, setIsLoading] = useState(true)

  const clearSession = useCallback(() => {
    setUser(null)
    setRole(null)
    setFacultyId(null)
    setIsLoading(false)
  }, [])

  const verifySession = useCallback(async (session) => {
    if (!session?.user) {
      clearSession()
      return false
    }

    try {
      const identity = await getVerifiedApplicationIdentity(session.access_token)
      if (String(identity.user_id) !== String(session.user.id)) throw new Error('The verified identity did not match the signed-in account.')
      setUser({ ...session.user, appRole: identity.role })
      setRole(identity.role)
      setFacultyId(identity.faculty_id ?? null)
      setIsLoading(false)
      return true
    } catch (error) {
      await supabase.auth.signOut()
      clearSession()
      throw error
    }
  }, [clearSession])

  useEffect(() => {
    let isMounted = true
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT' && isMounted) {
        clearSession()
      }
    })

    async function restoreSession() {
      const { data, error } = await supabase.auth.getSession()
      if (!isMounted) return

      if (error) {
        clearSession()
        return
      }

      try {
        await verifySession(data.session)
      } catch {
        // Keep protected routes unavailable when administrator access cannot be verified.
      }
    }

    restoreSession()

    return () => {
      isMounted = false
      subscription.unsubscribe()
    }
  }, [clearSession, verifySession])

  const login = useCallback(async ({ email, password }) => {
    const { data, error } = await supabase.auth.signInWithPassword({ email, password })

    if (error) {
      throw new Error(error.message)
    }

    try {
      const identity = await getVerifiedApplicationIdentity(data.session.access_token)
      if (String(identity.user_id) !== String(data.user.id)) throw new Error('The verified identity did not match the signed-in account.')
      setUser({ ...data.user, appRole: identity.role })
      setRole(identity.role)
      setFacultyId(identity.faculty_id ?? null)
      setIsLoading(false)
      return identity.role
    } catch (verificationError) {
      await supabase.auth.signOut()
      clearSession()
      throw verificationError.status === 403 ? new Error(UNAUTHORIZED_MESSAGE) : verificationError
    }
  }, [clearSession])

  const logout = useCallback(async () => {
    const { error } = await supabase.auth.signOut()
    clearSession()
    if (error) throw new Error(error.message)
  }, [clearSession])

  const value = useMemo(() => ({
    user,
    role,
    facultyId,
    isAdministrator: role === 'administrator',
    isFaculty: role === 'faculty',
    isLoading,
    isAuthenticated: Boolean(user),
    login,
    logout,
  }), [user, role, facultyId, isLoading, login, logout])

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth() {
  const context = useContext(AuthContext)
  if (!context) {
    throw new Error('useAuth must be used inside an AuthProvider.')
  }
  return context
}
