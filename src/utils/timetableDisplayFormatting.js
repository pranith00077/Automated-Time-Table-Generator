export function formatTimetableTime(value) {
  const text = String(value ?? '').trim()
  const match = /^(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(text)
  if (!match) return text
  const hour = Number(match[1])
  const minute = Number(match[2])
  if (hour > 23 || minute > 59) return text
  const displayHour = hour % 12 || 12
  return `${displayHour}:${match[2]} ${hour < 12 ? 'AM' : 'PM'}`
}

export function formatTimetableTimeRange(slot, separator = '–') {
  if (!slot?.start_time && !slot?.end_time) return ''
  const start = formatTimetableTime(slot.start_time)
  const end = formatTimetableTime(slot.end_time)
  const startMeridiem = /\s(AM|PM)$/.exec(start)?.[1]
  const endMeridiem = /\s(AM|PM)$/.exec(end)?.[1]
  if (startMeridiem && startMeridiem === endMeridiem) return `${start.slice(0, -3)}${separator}${end}`
  return `${start}${separator}${end}`
}

export function formatTimetableSlotTiming(slot) {
  // buildTimetableColumns chooses the first slot in the selected schedule as
  // the column's header timing. day_slots remains available to render the
  // matching day, but combining its values mixes day-specific schedules into
  // one header and can display two ranges for a single class.
  const selectedSlot = slot?.start_time || slot?.end_time
    ? slot
    : slot?.day_slots?.values().next().value
  return formatTimetableTimeRange(selectedSlot)
}

export function withSequentialClassLabels(columns) {
  let classNumber = 0
  return (columns ?? []).map((column) => ({
    ...column,
    display_label: column.is_break === true ? 'BREAK' : `Class ${++classNumber}`,
  }))
}
