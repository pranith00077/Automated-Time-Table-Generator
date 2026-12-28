export function sectionsForBranch(sections, branchId) {
  if (!branchId) return []
  return (sections ?? []).filter((section) => String(section.branch_id) === String(branchId))
}

export function branchRequestIsCurrent(requestId, currentRequestId, requestBranchId, selectedBranchId) {
  return requestId === currentRequestId && String(requestBranchId ?? '') === String(selectedBranchId ?? '')
}
