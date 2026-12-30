import { createElement } from 'react'
import { isCustomSectionActivity, sectionActivityLabel } from '../utils/sectionActivity.js'
import { getTimetableSubjectLabel } from '../utils/timetableSubjectLabel.js'
import { formatTimetableTimeRange } from '../utils/timetableDisplayFormatting.js'

function entryAtPeriod(entries, periodNumber) {
  return entries.find((entry) => (
    periodNumber >= entry.period_number
    && periodNumber < entry.period_number + Math.max(1, Number(entry.period_count) || 1)
  )) ?? null
}

function slotForDay(period, dayNumber) {
  if (!period.day_slots) return period
  return period.day_slots.get(Number(dayNumber)) ?? (period.day_slots.has(0) ? period.day_slots.get(0) : null)
}

function sameCustomActivity(left, right) {
  return isCustomSectionActivity(left)
    && isCustomSectionActivity(right)
    && left.custom_activity_id === right.custom_activity_id
    && left.custom_activity_name === right.custom_activity_name
    && left.section_id === right.section_id
    && left.day_of_week === right.day_of_week
    && left.activity_type === right.activity_type
}

function customActivitySpan(entry, startIndex, dayEntries, periods, dayNumber) {
  let span = 1
  let previousPeriod = periods[startIndex].period_number
  let previousSlot = slotForDay(periods[startIndex], dayNumber)
  for (let nextIndex = startIndex + 1; nextIndex < periods.length; nextIndex += 1) {
    const next = periods[nextIndex]
    const nextSlot = slotForDay(next, dayNumber)
    if (next.is_break === true) {
      if (nextSlot) break
      span += 1
      continue
    }
    if (!nextSlot || Number(next.period_number) !== Number(previousPeriod) + 1) break
    const nextEntry = entryAtPeriod(dayEntries, next.period_number)
    if (!nextEntry || Number(nextEntry.period_number) !== Number(next.period_number) || !sameCustomActivity(entry, nextEntry)) break
    if (previousSlot?.end_time && nextSlot.start_time && String(nextSlot.start_time) < String(previousSlot.end_time)) break
    span += 1
    previousPeriod = next.period_number
    previousSlot = nextSlot
  }
  return { span, lastSlot: previousSlot }
}

function cellContent(entry, span) {
  if (!entry) return null
  const activityType = entry.activity_type ?? 'normal'
  const activityLabel = activityType === 'normal' ? null : sectionActivityLabel(activityType, entry.custom_activity_name)
  const title = activityLabel || getTimetableSubjectLabel(entry)
  const children = [createElement('strong', { key: 'title' }, title)]
  if (span > 1 && !isCustomSectionActivity(entry)) {
    const finalPeriod = entry.period_number + span - 1
    children.push(createElement('em', { key: 'period-range' }, `Class ${entry.period_number}–Class ${finalPeriod}`))
  }
  return children
}

export function TimetableDayRow({ day, dayNumber, sectionId = null, entries, periods, renderEntryContent = null, getEntryClassName = null, breakMerges = null }) {
  const dayEntries = entries
    .filter((entry) => (sectionId == null || entry.section_id === sectionId) && entry.day_of_week === dayNumber)
  const cells = [createElement('th', { key: 'day', scope: 'row' }, day)]

  for (let index = 0; index < periods.length;) {
    const period = periods[index]
    if (period.is_break === true) {
      const dayBreak = slotForDay(period, dayNumber)
      const mergedBreak = breakMerges?.get(period.slot_order)
      if (mergedBreak?.coveredDays.has(dayNumber) && !mergedBreak.starts.has(dayNumber)) {
        index += 1
        continue
      }
      cells.push(createElement('td', {
        key: `break-${period.slot_order}`,
        className: dayBreak ? 'timetable-break-column' : 'timetable-empty-break-column',
        rowSpan: mergedBreak?.starts.get(dayNumber),
        'aria-label': dayBreak ? `Break ${formatTimetableTimeRange(dayBreak, ' to ')}` : undefined,
      }, dayBreak ? [
        createElement('strong', { key: 'label' }, 'BREAK'),
        createElement('small', { key: 'time' }, formatTimetableTimeRange(dayBreak)),
      ] : null))
      index += 1
      continue
    }
    const daySlot = slotForDay(period, dayNumber)
    const entry = entryAtPeriod(dayEntries, period.period_number)
    const offset = entry ? period.period_number - entry.period_number : 0
    let span = 1
    let customLastSlot = null
    if (entry && offset === 0 && isCustomSectionActivity(entry)) {
      const customRange = customActivitySpan(entry, index, dayEntries, periods, dayNumber)
      span = customRange.span
      customLastSlot = customRange.lastSlot
    } else if (entry && offset === 0) {
      const finalPeriod = entry.period_number + Math.max(1, Number(entry.period_count) || 1)
      let nextIndex = index + 1
      let previousPeriodNumber = period.period_number
      while (nextIndex < periods.length) {
        const next = periods[nextIndex]
        const nextDaySlot = slotForDay(next, dayNumber)
        if (next.is_break && nextDaySlot) break
        if (!next.is_break && next.period_number >= finalPeriod) break
        if (!next.is_break && (next.period_number !== previousPeriodNumber + 1 || !nextDaySlot || entryAtPeriod(dayEntries, next.period_number) !== entry)) break
        span += 1
        if (!next.is_break) previousPeriodNumber = next.period_number
        nextIndex += 1
      }
    }
    const activityType = entry?.activity_type ?? 'normal'
    const activityLabel = activityType === 'normal' ? null : sectionActivityLabel(activityType, entry?.custom_activity_name)
    const activityClassType = isCustomSectionActivity(entry) ? 'custom' : activityType
    const classes = [entry ? 'scheduled' : '', entry && offset > 0 ? 'scheduled-continuation' : '', activityLabel ? `activity-${activityClassType}` : '', span > 1 ? 'merged' : '']
      .filter(Boolean)
      .join(' ')
    const customClassName = entry && typeof getEntryClassName === 'function' ? getEntryClassName(entry) : ''

    cells.push(createElement('td', {
      key: `teaching-${period.period_number}`,
      className: [classes, customClassName].filter(Boolean).join(' '),
      colSpan: span > 1 ? span : undefined,
      'data-period-start': period.period_number,
      'data-start-time': daySlot?.start_time,
      'data-end-time': daySlot?.end_time,
      'aria-label': entry && offset > 0 ? `Continuation of ${entry.subject_name || entry.subject_code || 'scheduled activity'}` : undefined,
    }, [
      daySlot?.start_time && (customLastSlot?.end_time || daySlot?.end_time) ? createElement('small', { key: 'time', className: 'timetable-slot-time' }, formatTimetableTimeRange(customLastSlot ? { ...daySlot, end_time: customLastSlot.end_time } : daySlot)) : null,
      entry && offset > 0
        ? createElement('span', { key: 'continued', className: 'timetable-entry-continuation', 'aria-hidden': 'true' }, 'Continued')
        : entry && typeof renderEntryContent === 'function' && entry.activity_type === 'normal'
          ? renderEntryContent(entry, Math.max(1, Number(entry.period_count) || 1))
          : cellContent(entry, isCustomSectionActivity(entry) ? span : Math.max(1, Number(entry?.period_count) || 1)),
    ]))
    index += span
  }

  return createElement('tr', { key: dayNumber }, cells)
}
