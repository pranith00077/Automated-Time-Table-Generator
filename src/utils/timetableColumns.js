function startTimeKey(slot) {
  const value = String(slot.start_time ?? '')
  return value.includes(':') ? value : '99:99:99'
}

export function buildTimetableColumns(teachingSlots, breakSlots) {
  const allSlots = [
    ...(teachingSlots ?? []).map((slot) => ({ ...slot, is_break: false })),
    ...(breakSlots ?? []).map((slot) => ({ ...slot, is_break: true })),
  ].filter((slot) => slot.is_enabled !== false)
  if (allSlots.length && allSlots.every((slot) => slot.slot_order == null)) {
    const teachingPeriods = new Set(allSlots.filter((slot) => !slot.is_break).map((slot) => Number(slot.period_number)))
    const breakNumbersAreTimelinePositions = allSlots.filter((slot) => slot.is_break).every((slot) => (
      Number(slot.period_number) > 0
      && Number(slot.period_number) <= teachingPeriods.size + allSlots.filter((item) => item.is_break).length
      && !teachingPeriods.has(Number(slot.period_number))
    ))
    if (breakNumbersAreTimelinePositions) {
      const byPosition = new Map()
      for (const slot of allSlots) {
        const position = Number(slot.period_number)
        const column = byPosition.get(position) ?? {
          is_break: slot.is_break === true,
          period_number: slot.is_break ? null : position,
          slot_order: position,
          day_slots: new Map(),
        }
        column.day_slots.set(Number(slot.day_of_week) || 0, slot)
        byPosition.set(position, column)
      }
      return [...byPosition.values()].sort((left, right) => left.slot_order - right.slot_order)
        .map((column) => ({ ...column, ...column.day_slots.values().next().value }))
    }
    const legacy = [...allSlots].sort((left, right) => startTimeKey(left).localeCompare(startTimeKey(right)))
    return legacy.map((slot, index) => ({
      ...slot,
      slot_order: Number(slot.period_number) || index + 1,
      is_break: slot.is_break === true,
    }))
  }
  const perDay = new Map()
  for (const slot of allSlots) {
    const day = Number(slot.day_of_week) || 0
    if (!perDay.has(day)) perDay.set(day, [])
    perDay.get(day).push(slot)
  }

  const maximumPeriod = Math.max(0, ...allSlots.filter((slot) => !slot.is_break).map((slot) => Number(slot.period_number) || 0))
  const breaksAfter = new Map()
  for (const [day, slots] of perDay) {
    slots.sort((left, right) => Number(left.slot_order ?? left.period_number) - Number(right.slot_order ?? right.period_number))
    let periodsBefore = 0
    for (const slot of slots) {
      if (slot.is_break) {
        const list = breaksAfter.get(periodsBefore) ?? []
        list.push({ day, slot })
        breaksAfter.set(periodsBefore, list)
      } else {
        periodsBefore = Number(slot.period_number) || periodsBefore + 1
      }
    }
  }

  const columns = []
  for (let period = 1; period <= maximumPeriod; period += 1) {
    const periodSlots = new Map()
    for (const [day, slots] of perDay) {
      const slot = slots.find((item) => !item.is_break && Number(item.period_number) === period)
      if (slot) periodSlots.set(day, slot)
    }
    const samplePeriod = periodSlots.values().next().value
    columns.push({ is_break: false, period_number: period, slot_order: samplePeriod?.slot_order, start_time: samplePeriod?.start_time, end_time: samplePeriod?.end_time, day_slots: periodSlots })
    const dayBreaks = breaksAfter.get(period) ?? []
    const count = Math.max(0, ...[...perDay.keys()].map((day) => dayBreaks.filter((item) => item.day === day).length))
    for (let index = 0; index < count; index += 1) {
      const breakSlotsByDay = new Map()
      for (const item of dayBreaks) {
        const ordinal = dayBreaks.filter((candidate) => candidate.day === item.day && candidate.slot.slot_order < item.slot.slot_order).length
        if (ordinal === index) breakSlotsByDay.set(item.day, item.slot)
      }
      const sample = breakSlotsByDay.values().next().value
      columns.push({
        is_break: true,
        period_number: null,
        day_slots: breakSlotsByDay,
        start_time: sample?.start_time,
        end_time: sample?.end_time,
        slot_order: sample?.slot_order ?? `break-${period}-${index + 1}`,
      })
    }
  }
  return columns
}
