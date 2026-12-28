export const MIN_PERIOD_COUNT = 1
export const MAX_PERIOD_COUNT = 15

export function parsePeriodCount(value) {
  const text = String(value ?? '')
  if (!/^\d+$/.test(text)) return null
  const count = Number(text)
  return Number.isInteger(count) && count >= MIN_PERIOD_COUNT && count <= MAX_PERIOD_COUNT
    ? count
    : null
}

export function resizePeriodList(periods, count, createPeriod) {
  return numberScheduleBlocks(Array.from({ length: count }, (_, index) => periods[index] ?? createPeriod(index + 1)))
}

export function numberScheduleBlocks(periods) {
  let teachingPeriod = 0
  return (periods ?? []).map((period, index) => {
    const isBreak = period.is_break === true
    return {
      ...period,
      slot_order: index + 1,
      period_number: isBreak ? null : ++teachingPeriod,
    }
  })
}
