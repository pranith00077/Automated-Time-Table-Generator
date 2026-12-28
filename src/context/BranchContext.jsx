import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { supabase } from '../services/supabase.js'
import { initialBranchId, nextBranchId, SELECTED_BRANCH_STORAGE_KEY } from './branchSelection.js'

const BranchContext = createContext(null)

export function BranchProvider({ children }) {
  const [branches, setBranches] = useState([])
  const [selectedBranchId, setSelectedBranchIdState] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let isMounted = true

    async function loadBranches() {
      let storedBranchId = null
      let storageError = ''
      try {
        storedBranchId = window.localStorage.getItem(SELECTED_BRANCH_STORAGE_KEY)
      } catch {
        storageError = 'Branch selection could not be read from this browser. Your selection will apply until the page is closed.'
      }

      try {
        const { data, error: queryError } = await supabase
          .from('branches')
          .select('id, code, name')
          .order('code')
        if (queryError) throw queryError
        if (!isMounted) return

        const availableBranches = data ?? []
        const nextId = initialBranchId(availableBranches, storedBranchId)
        setBranches(availableBranches)
        setSelectedBranchIdState(nextId)
        setError(storageError)

        try {
          if (nextId) window.localStorage.setItem(SELECTED_BRANCH_STORAGE_KEY, nextId)
          else window.localStorage.removeItem(SELECTED_BRANCH_STORAGE_KEY)
        } catch {
          setError('Branch selection could not be saved in this browser. Your selection will apply until the page is closed.')
        }
      } catch {
        if (!isMounted) return
        setBranches([])
        setSelectedBranchIdState(null)
        setError('Branches could not be loaded. Check your connection and administrator access, then refresh the page.')
      } finally {
        if (isMounted) setLoading(false)
      }
    }

    loadBranches()
    return () => { isMounted = false }
  }, [])

  const setSelectedBranchId = useCallback((requestedBranchId) => {
    const nextId = nextBranchId(branches, selectedBranchId, requestedBranchId)
    if (nextId === selectedBranchId) return

    setSelectedBranchIdState(nextId)
    try {
      if (nextId) window.localStorage.setItem(SELECTED_BRANCH_STORAGE_KEY, nextId)
      else window.localStorage.removeItem(SELECTED_BRANCH_STORAGE_KEY)
      setError('')
    } catch {
      setError('Branch selection could not be saved in this browser. Your selection will apply until the page is closed.')
    }
  }, [branches, selectedBranchId])

  const selectedBranch = useMemo(
    () => branches.find((branch) => String(branch.id) === String(selectedBranchId)) ?? null,
    [branches, selectedBranchId],
  )
  const value = useMemo(() => ({
    branches,
    selectedBranch,
    selectedBranchId,
    setSelectedBranchId,
    loading,
    error,
  }), [branches, selectedBranch, selectedBranchId, setSelectedBranchId, loading, error])

  return <BranchContext.Provider value={value}>{children}</BranchContext.Provider>
}

export function useBranch() {
  const context = useContext(BranchContext)
  if (!context) throw new Error('useBranch must be used inside a BranchProvider.')
  return context
}
