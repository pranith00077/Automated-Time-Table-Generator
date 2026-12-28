import { createElement } from 'react'
import { sectionActivityLabel } from '../utils/sectionActivity.js'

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

function cellContent(entry, span) {
  if (!entry) return null
  const activityType = entry.activity_type ?? 'normal'
  const activityLabel = activityType === 'normal' ? null : sectionActivityLabel(activityType)
  const title = activityLabel || entry.subject_name || entry.subject_code
  const children = [createElement('strong', { key: 'title' }, title)]

  if (!activityLabel && entry.subject_code && entry.subject_name) {
    children.push(createElement('span', { key: 'code' }, entry.subject_code))
  }
  if (!activityLabel && entry.faculty_name) {
    children.push(createElement('small', { key: 'faculty' }, `Faculty: ${entry.faculty_name}`))
  }
  if (!activityLabel && (entry.room_name || entry.room_code)) {
    children.push(createElement('small', { key: 'room' }, `Room: ${entry.room_name || entry.room_code}`))
  }
  if (span > 1) {
    const finalPeriod = entry.period_number + span - 1
    children.push(createElement('em', { key: 'period-range' }, `P${entry.period_number}–P${finalPeriod}`))
  }
  return children
}

export function TimetableDayRow({ day, dayNumber, sectionId, entries, periods, renderEntryContent = null }) {
  const dayEntries = entries
    .filter((entry) => entry.section_id === sectionId && entry.day_of_week === dayNumber)
  const cells = [createElement('th', { key: 'day', scope: 'row' }, day)]

  for (let index = 0; index < periods.length;) {
    const period = periods[index]
    if (period.is_break === true) {
      const dayBreak = slotForDay(period, dayNumber)
      cells.push(createElement('td', {
        key: `break-${period.slot_order}`,
        className: dayBreak ? 'timetable-break-column' : 'timetable-empty-break-column',
        'aria-label': dayBreak ? `Break ${dayBreak.start_time} to ${dayBreak.end_time}` : undefined,
      }, dayBreak ? [
        createElement('strong', { key: 'label' }, 'BREAK'),
        createElement('small', { key: 'time' }, `${dayBreak.start_time}–${dayBreak.end_time}`),
      ] : null))
      index += 1
      continue
    }
    const daySlot = slotForDay(period, dayNumber)
    const entry = entryAtPeriod(dayEntries, period.period_number)
    const offset = entry ? period.period_number - entry.period_number : 0
    let span = 1
    if (entry && offset === 0) {
      const finalPeriod = entry.period_number + Math.max(1, Number(entry.period_count) || 1)
      let nextIndex = index + 1
      while (nextIndex < periods.length) {
        const next = periods[nextIndex]
        const nextDaySlot = slotForDay(next, dayNumber)
        if (next.is_break && nextDaySlot) break
        if (!next.is_break && next.period_number >= finalPeriod) break
        if (!next.is_break && (!nextDaySlot || entryAtPeriod(dayEntries, next.period_number) !== entry)) break
        span += 1
        nextIndex += 1
      }
    }
    const activityType = entry?.activity_type ?? 'normal'
    const activityLabel = activityType === 'normal' ? null : sectionActivityLabel(activityType)
    const classes = [entry ? 'scheduled' : '', entry && offset > 0 ? 'scheduled-continuation' : '', activityLabel ? `activity-${activityType}` : '', span > 1 ? 'merged' : '']
      .filter(Boolean)
      .join(' ')

    cells.push(createElement('td', {
      key: `teaching-${period.period_number}`,
      className: classes,
      colSpan: span > 1 ? span : undefined,
      'data-period-start': period.period_number,
      'data-start-time': daySlot?.start_time,
      'data-end-time': daySlot?.end_time,
      'aria-label': entry && offset > 0 ? `Continuation of ${entry.subject_name || entry.subject_code || 'scheduled activity'}` : undefined,
    }, [
      daySlot?.start_time && daySlot?.end_time ? createElement('small', { key: 'time', className: 'timetable-slot-time' }, `${daySlot.start_time}–${daySlot.end_time}`) : null,
      entry && offset > 0
        ? createElement('span', { key: 'continued', className: 'timetable-entry-continuation', 'aria-hidden': 'true' }, 'Continued')
        : entry && typeof renderEntryContent === 'function' && entry.activity_type === 'normal'
          ? renderEntryContent(entry, Math.max(1, Number(entry.period_count) || 1))
          : cellContent(entry, Math.max(1, Number(entry?.period_count) || 1)),
    ]))
    index += span
  }

  return createElement('tr', { key: dayNumber }, cells)
}
