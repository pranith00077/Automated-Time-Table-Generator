export function formatTimetableSectionLabel(section) {
  const sectionName = String(section?.section_name ?? '').trim()
  const branchName = String(section?.branch_name ?? '').trim()
  const fallbackName = sectionName || String(section?.id ?? 'Section')

  return branchName ? `${branchName} – ${fallbackName}` : fallbackName
}
