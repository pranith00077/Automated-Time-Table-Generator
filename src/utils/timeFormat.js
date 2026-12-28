export function to12HourParts(value) {
  const match = String(value ?? '').match(/^(\d{1,2}):(\d{2})/)
  if (!match) return { hour: '', minute: '', meridiem: '' }

  const hour24 = Number(match[1])
  const minute = Number(match[2])
  if (hour24 < 0 || hour24 > 23 || minute < 0 || minute > 59) {
    return { hour: '', minute: '', meridiem: '' }
  }

  return {
    hour: String(hour24 % 12 || 12).padStart(2, '0'),
    minute: String(minute).padStart(2, '0'),
    meridiem: hour24 >= 12 ? 'PM' : 'AM',
  }
}

export function from12HourParts(value) {
  const hour = Number(value?.hour)
  const minute = Number(value?.minute)
  const meridiem = value?.meridiem
  if (!Number.isInteger(hour) || hour < 1 || hour > 12
    || !Number.isInteger(minute) || minute < 0 || minute > 59
    || !['AM', 'PM'].includes(meridiem)) return null

  const hour24 = (hour % 12) + (meridiem === 'PM' ? 12 : 0)
  return `${String(hour24).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}

export function minutesFrom24HourTime(value) {
  const match = String(value ?? '').match(/^(\d{2}):(\d{2})$/)
  if (!match) return null
  const hour = Number(match[1])
  const minute = Number(match[2])
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null
  return hour * 60 + minute
}
