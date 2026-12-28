const INVALIDATION_KEY = 'timetable-inputs-updated'
const INVALIDATION_EVENT = 'timetable-inputs-updated'

export function notifyTimetableInputsChanged() {
  const revision = `${Date.now()}-${Math.random()}`
  window.dispatchEvent(new CustomEvent(INVALIDATION_EVENT, { detail: revision }))
  try {
    window.localStorage.setItem(INVALIDATION_KEY, revision)
  } catch {
    // The in-tab event still invalidates the preview when storage is unavailable.
  }
}

export function subscribeToTimetableInputChanges(callback) {
  const onSameTabChange = () => callback()
  const onStorageChange = (event) => {
    if (event.key === INVALIDATION_KEY) callback()
  }
  window.addEventListener(INVALIDATION_EVENT, onSameTabChange)
  window.addEventListener('storage', onStorageChange)
  return () => {
    window.removeEventListener(INVALIDATION_EVENT, onSameTabChange)
    window.removeEventListener('storage', onStorageChange)
  }
}

export const notifySectionActivitiesChanged = notifyTimetableInputsChanged
export const subscribeToSectionActivityChanges = subscribeToTimetableInputChanges
