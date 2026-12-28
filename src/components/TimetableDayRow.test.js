import assert from 'node:assert/strict'
import test from 'node:test'
import { TimetableDayRow } from './TimetableDayRow.js'

test('a consecutive teaching entry can cross breaks without swallowing break cells', () => {
  const row = TimetableDayRow({
    day: 'Saturday',
    dayNumber: 6,
    sectionId: 'section-a',
    entries: [{ section_id: 'section-a', day_of_week: 6, period_number: 2, period_count: 2, subject_name: 'Lab' }],
    periods: [
      { slot_order: 1, period_number: 1, is_break: false },
      { slot_order: 2, period_number: 2, is_break: false },
      { slot_order: 3, period_number: null, is_break: true, start_time: '11:30', end_time: '11:45' },
      { slot_order: 4, period_number: 3, is_break: false },
      { slot_order: 5, period_number: null, is_break: true, start_time: '12:45', end_time: '13:45' },
      { slot_order: 6, period_number: 4, is_break: false },
    ],
    showBreakCells: true,
  })
  const cells = row.props.children
  assert.equal(cells.length, 7)
  assert.equal(cells[2].props.colSpan, undefined)
  assert.equal(cells[3].props.className, 'timetable-break-column')
  assert.match(cells[4].props.className, /scheduled-continuation/)
  assert.equal(cells[5].props.className, 'timetable-break-column')
})
