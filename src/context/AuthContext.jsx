import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { supabase } from '../services/supabase.js'

const AuthContext = createContext(null)
const UNAUTHORIZED_MESSAGE = 'You are not authorized as an administrator.'

async function isAdministrator(userId) {
  const { data, error } = await supabase
    .from('admin_users')
    .select('user_id')
    .eq('user_id', userId)
    .maybeSingle()

  if (error) {
    throw new Error('Unable to verify administrator access. Please try again.')
  }

  return Boolean(data)
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null)
  const [isLoading, setIsLoading] = useState(true)

  const clearSession = useCallback(() => {
    setUser(null)
    setIsLoading(false)
  }, [])

  const verifySession = useCallback(async (session) => {
    if (!session?.user) {
      clearSession()
      return false
    }

    try {
      const authorized = await isAdministrator(session.user.id)
      if (!authorized) {
        await supabase.auth.signOut()
        clearSession()
        return false
      }

      setUser(session.user)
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
      const authorized = await isAdministrator(data.user.id)
      if (!authorized) {
        await supabase.auth.signOut()
        clearSession()
        throw new Error(UNAUTHORIZED_MESSAGE)
      }

      setUser(data.user)
      setIsLoading(false)
    } catch (verificationError) {
      await supabase.auth.signOut()
      clearSession()
      throw verificationError
    }
  }, [clearSession])

  const logout = useCallback(async () => {
    const { error } = await supabase.auth.signOut()
    clearSession()
    if (error) throw new Error(error.message)
  }, [clearSession])

  const value = useMemo(() => ({
    user,
    isLoading,
    isAuthenticated: Boolean(user),
    login,
    logout,
  }), [user, isLoading, login, logout])

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth() {
  const context = useContext(AuthContext)
  if (!context) {
    throw new Error('useAuth must be used inside an AuthProvider.')
  }
  return context
}
