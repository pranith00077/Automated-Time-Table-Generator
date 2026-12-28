export const SELECTED_BRANCH_STORAGE_KEY = 'college-timetable.selected-branch-id'

function branchExists(branches, branchId) {
  return branches.some((branch) => String(branch.id) === String(branchId))
}

export function initialBranchId(branches, storedBranchId) {
  if (storedBranchId && branchExists(branches, storedBranchId)) {
    return String(storedBranchId)
  }
  return branches.length ? String(branches[0].id) : null
}

export function nextBranchId(branches, currentBranchId, requestedBranchId) {
  if (requestedBranchId && branchExists(branches, requestedBranchId)) {
    return String(requestedBranchId)
  }
  if (currentBranchId && branchExists(branches, currentBranchId)) {
    return String(currentBranchId)
  }
  return branches.length ? String(branches[0].id) : null
}
