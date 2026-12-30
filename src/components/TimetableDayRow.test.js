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

test('a normal timetable cell displays only its abbreviation, falling back to subject name', () => {
  const row = TimetableDayRow({
    day: 'Monday', dayNumber: 1,
    entries: [{ id: 'subject', day_of_week: 1, period_number: 1, period_count: 1, subject_code: 'CS301', subject_name: 'Artificial Intelligence', abbreviation: 'AI', faculty_name: 'Dr. Faculty', room_name: 'Room 1' }],
    periods: [{ period_number: 1, slot_order: 1, is_break: false }],
  })
  const cell = row.props.children[1]
  assert.equal(cell.props.children[1][0].props.children, 'AI')

  const fallbackRow = TimetableDayRow({
    day: 'Monday', dayNumber: 1,
    entries: [{ id: 'subject', day_of_week: 1, period_number: 1, period_count: 1, subject_code: 'CS302', subject_name: 'Operating Systems', abbreviation: '' }],
    periods: [{ period_number: 1, slot_order: 1, is_break: false }],
  })
  assert.equal(fallbackRow.props.children[1].props.children[1][0].props.children, 'Operating Systems')
})

test('a faculty lab session spanning three consecutive classes renders once in one merged cell', () => {
  let contentRenderCount = 0
  const row = TimetableDayRow({
    day: 'Monday',
    dayNumber: 1,
    entries: [{ id: 'lab-session', day_of_week: 1, period_number: 2, period_count: 3, subject_name: 'Robotics Lab', activity_type: 'normal' }],
    periods: [1, 2, 3, 4, 5].map((period_number) => ({ period_number, slot_order: period_number, is_break: false })),
    renderEntryContent: (entry, span) => {
      contentRenderCount += 1
      return { subject: entry.subject_name, span }
    },
  })
  const cells = row.props.children
  const labCell = cells.find((cell) => cell.props.className?.includes('merged'))
  assert.equal(labCell.props.colSpan, 3)
  assert.equal(labCell.props['data-period-start'], 2)
  assert.deepEqual(labCell.props.children[1], { subject: 'Robotics Lab', span: 3 })
  assert.equal(contentRenderCount, 1)
})

test('separate theory sessions stay separate and a lab span stops at its break', () => {
  const theoryRow = TimetableDayRow({
    day: 'Monday', dayNumber: 1,
    entries: [
      { id: 'theory-one', day_of_week: 1, period_number: 1, period_count: 1, subject_name: 'Math' },
      { id: 'theory-two', day_of_week: 1, period_number: 2, period_count: 1, subject_name: 'Math' },
    ],
    periods: [1, 2].map((period_number) => ({ period_number, slot_order: period_number, is_break: false })),
  })
  assert.equal(theoryRow.props.children.filter((cell) => cell.props.className?.includes('scheduled')).length, 2)
  assert.equal(theoryRow.props.children.some((cell) => cell.props.colSpan > 1), false)

  const labRow = TimetableDayRow({
    day: 'Monday', dayNumber: 1,
    entries: [{ id: 'lab-session', day_of_week: 1, period_number: 1, period_count: 3, subject_name: 'Robotics Lab' }],
    periods: [
      { period_number: 1, slot_order: 1, is_break: false },
      { period_number: null, slot_order: 2, is_break: true },
      { period_number: 2, slot_order: 3, is_break: false },
      { period_number: 3, slot_order: 4, is_break: false },
    ],
  })
  const labCells = labRow.props.children.filter((cell) => cell.props.className?.includes('scheduled'))
  assert.equal(labRow.props.children[2].props.className, 'timetable-break-column')
  assert.equal(labCells.some((cell) => cell.props.colSpan > 1), false)
})

test('a missing teaching period prevents a lab cell from spanning a schedule gap', () => {
  const row = TimetableDayRow({
    day: 'Monday', dayNumber: 1,
    entries: [{ id: 'lab-session', day_of_week: 1, period_number: 1, period_count: 3, subject_name: 'Robotics Lab' }],
    periods: [1, 3].map((period_number) => ({ period_number, slot_order: period_number, is_break: false, day_slots: new Map([[1, {}]]) })),
  })
  assert.equal(row.props.children.some((cell) => cell.props.colSpan > 1), false)
})
