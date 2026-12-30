const CONNECTING_WORDS = new Set(['and', 'of', 'the', 'in'])

export function generateSubjectAbbreviation(subjectName, subjectType = '') {
  const words = String(subjectName ?? '').match(/[A-Za-z0-9]+/g) ?? []
  const hasLabWord = words.some((word) => word.toLowerCase() === 'lab')
  const initials = words
    .filter((word) => !CONNECTING_WORDS.has(word.toLowerCase()) && word.toLowerCase() !== 'lab')
    .map((word) => word.toLowerCase() === 'database' ? 'DB' : word[0].toUpperCase())
    .join('')
  if (!initials) return ''
  const isLab = String(subjectType).toLowerCase() === 'lab' || hasLabWord
  return isLab ? `${initials}-LAB` : initials
}
