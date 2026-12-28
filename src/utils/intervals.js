export function clockMinutes(value) {
  const match = String(value ?? '').slice(0, 5).match(/^(\d{2}):(\d{2})$/)
  if (!match) return null
  const hours = Number(match[1])
  const minutes = Number(match[2])
  return hours < 24 && minutes < 60 ? hours * 60 + minutes : null
}

export function intervalsOverlap(left, right) {
  if (Number(left?.day_of_week) !== Number(right?.day_of_week)) return false
  const leftStart = clockMinutes(left?.start_time)
  const leftEnd = clockMinutes(left?.end_time)
  const rightStart = clockMinutes(right?.start_time)
  const rightEnd = clockMinutes(right?.end_time)
  return leftStart !== null && leftEnd !== null && rightStart !== null && rightEnd !== null
    && leftStart < rightEnd && rightStart < leftEnd
}

export function intervalFits(slot, availability) {
  if (Number(slot?.day_of_week) !== Number(availability?.day_of_week)) return false
  const slotStart = clockMinutes(slot?.start_time)
  const slotEnd = clockMinutes(slot?.end_time)
  const availableStart = clockMinutes(availability?.start_time)
  const availableEnd = clockMinutes(availability?.end_time)
  return slotStart !== null && slotEnd !== null && availableStart !== null && availableEnd !== null
    && availableStart <= slotStart && slotEnd <= availableEnd
}
