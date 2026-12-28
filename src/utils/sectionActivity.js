export const SECTION_ACTIVITY_TYPES = Object.freeze([
  { value: 'library', label: 'Library' },
  { value: 'no_class', label: 'No Class' },
  { value: 'seminar', label: 'Seminar' },
])

const SECTION_ACTIVITY_LABELS = new Map(SECTION_ACTIVITY_TYPES.map(({ value, label }) => [value, label]))

export function isSectionActivityType(value) {
  return SECTION_ACTIVITY_LABELS.has(value)
}

export function sectionActivityLabel(value) {
  return SECTION_ACTIVITY_LABELS.get(value) ?? 'Section activity'
}
