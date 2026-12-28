import { minutesFrom24HourTime } from './timeFormat.js'

function clock(minutes) {
  const value = Math.max(0, minutes)
  return `${String(Math.floor(value / 60) % 24).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`
}

export function buildDaySpecificSlots(days, periods, breakEnabledByDay) {
  return days.flatMap((day) => {
    let removedMinutes = 0
    let periodNumber = 0
    return periods.map((period, index) => {
      const baseStart = minutesFrom24HourTime(period.start_time)
      const baseEnd = minutesFrom24HourTime(period.end_time)
      const enabled = !period.is_break || breakEnabledByDay?.[day]?.[period.slot_order] !== false
      const startTime = clock(baseStart - removedMinutes)
      const endTime = clock(baseEnd - removedMinutes)
      if (period.is_break && !enabled) removedMinutes += baseEnd - baseStart
      else if (!period.is_break) periodNumber += 1
      return {
        day_of_week: Number(day),
        slot_order: index + 1,
        period_number: period.is_break ? null : periodNumber,
        start_time: startTime,
        end_time: endTime,
        is_break: period.is_break === true,
        is_enabled: enabled,
      }
    })
  })
}
