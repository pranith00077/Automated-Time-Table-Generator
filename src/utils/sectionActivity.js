export const SECTION_ACTIVITY_TYPES = Object.freeze([
  { value: 'library', label: 'Library' },
  { value: 'no_class', label: 'No Class' },
  { value: 'seminar', label: 'Seminar' },
])

const SECTION_ACTIVITY_LABELS = new Map(SECTION_ACTIVITY_TYPES.map(({ value, label }) => [value, label]))

export function isSectionActivityType(value) {
  return SECTION_ACTIVITY_LABELS.has(value)
}

export function sectionActivityLabel(value, customName = '') {
  return String(customName ?? '').trim() || SECTION_ACTIVITY_LABELS.get(value) || 'Section activity'
}

export function isCustomSectionActivity(activity) {
  return Boolean(activity?.custom_activity_id && String(activity?.custom_activity_name ?? '').trim())
}

export function slotTimeValue(value) {
  return String(value ?? '').slice(0, 5)
}

export function sectionActivityTimeOptions(slots, day, startTime = '') {
  const teachingSlots = (slots ?? []).filter((slot) => Number(slot.day_of_week) === Number(day)
    && slot.is_break !== true && slot.is_demo !== true && slot.is_enabled !== false)
  const starts = [...new Set(teachingSlots.map((slot) => slotTimeValue(slot.start_time)).filter(Boolean))].sort()
  const start = slotTimeValue(startTime)
  const ends = [...new Set(teachingSlots.map((slot) => slotTimeValue(slot.end_time))
    .filter((end) => end && (!start || end > start)))].sort()
  return { starts, ends }
}

export function configuredSectionActivitySlots(slots, day, startTime, endTime) {
  const start = slotTimeValue(startTime)
  const end = slotTimeValue(endTime)
  if (!start || !end || end <= start) return []
  const dayTeachingSlots = (slots ?? []).filter((slot) => Number(slot.day_of_week) === Number(day)
    && slot.is_break !== true && slot.is_demo !== true)
  const teachingSlots = dayTeachingSlots.filter((slot) => slot.is_enabled !== false)
  if (dayTeachingSlots.some((slot) => slot.is_enabled === false
    && slotTimeValue(slot.start_time) < end && slotTimeValue(slot.end_time) > start)) return []
  const starts = teachingSlots.some((slot) => slotTimeValue(slot.start_time) === start)
  const ends = teachingSlots.some((slot) => slotTimeValue(slot.end_time) === end)
  if (!starts || !ends) return []
  const overlapping = teachingSlots.filter((slot) => slotTimeValue(slot.start_time) < end && slotTimeValue(slot.end_time) > start)
  if (overlapping.some((slot) => slotTimeValue(slot.start_time) < start || slotTimeValue(slot.end_time) > end)) return []
  return overlapping.sort((a, b) => Number(a.slot_order ?? a.period_number) - Number(b.slot_order ?? b.period_number))
}
