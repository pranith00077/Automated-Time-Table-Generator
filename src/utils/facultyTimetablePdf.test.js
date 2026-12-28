import assert from 'node:assert/strict'
import test from 'node:test'
import { createFacultyTimetablePdfDocument, prepareFacultyTimetablePdf } from './facultyTimetablePdf.js'

test('prepares faculty PDF rows with breaks, free periods, period timing, and multi-period duration', () => {
  const data = {
    academic_year: { name: '2026–2027' }, faculty: { full_name: 'A. Faculty' },
    periods: [
      { day_of_week: 1, period_number: 1, start_time: '09:00', end_time: '10:00' },
      { day_of_week: 1, period_number: 2, start_time: '10:00', end_time: '10:15', is_break: true },
      { day_of_week: 1, period_number: 3, start_time: '10:15', end_time: '11:15' },
    ],
    entries: [{ day_of_week: 1, period_number: 1, period_count: 2, subject_name: 'Physics', branch_name: 'North', section_name: 'A', classroom: 'R1', start_time: '09:00', end_time: '11:15' }],
  }
  const prepared = prepareFacultyTimetablePdf(data, { collegeName: 'College' })
  assert.equal(prepared.collegeName, 'College')
  assert.equal(prepared.rows[0].cells[0].subject_name, 'Physics')
  assert.equal(prepared.rows[0].cells[0].branch_name, 'North')
  assert.equal(prepared.rows[0].cells[0].period_count, 2)
  assert.equal(prepared.rows[0].cells[1].kind, 'break')
  assert.equal(prepared.rows[0].cells[2].kind, 'free')
  assert.equal(prepared.columns[0].start_time, '09:00')
})

test('faculty PDF keeps Saturday breaks in chronology while spanning teaching periods by slot order', () => {
  const data = {
    academic_year: { name: '2026-2027' }, faculty: { full_name: 'A. Faculty' },
    periods: [
      { day_of_week: 6, slot_order: 1, period_number: 1, start_time: '09:00', end_time: '10:00' },
      { day_of_week: 6, slot_order: 2, period_number: 2, start_time: '10:30', end_time: '11:30' },
      { day_of_week: 6, slot_order: 3, period_number: null, start_time: '11:30', end_time: '11:45', is_break: true },
      { day_of_week: 6, slot_order: 4, period_number: 3, start_time: '11:45', end_time: '12:45' },
      { day_of_week: 6, slot_order: 5, period_number: null, start_time: '12:45', end_time: '13:45', is_break: true },
      { day_of_week: 6, slot_order: 6, period_number: 4, start_time: '13:45', end_time: '14:45' },
    ],
    entries: [{ id: 'lab', day_of_week: 6, period_number: 2, period_count: 3, slot_orders: [2, 4, 6], subject_name: 'Lab' }],
  }
  const prepared = prepareFacultyTimetablePdf(data)
  const cells = prepared.rows[5].cells
  assert.deepEqual(cells.map((cell) => cell.kind), ['free', 'class', 'break', 'class', 'break', 'class'])
  assert.deepEqual(prepared.columns.map((column) => column.label), ['Period 1', 'Period 2', 'BREAK', 'Period 3', 'BREAK', 'Period 4'])
})

test('generates the full A4 landscape timetable on exactly one page with conflict markings', async () => {
  const data = {
    academic_year: { name: '2026-2027' }, faculty: { full_name: 'Alexandra Faculty Member' },
    periods: Array.from({ length: 7 }, (_, index) => ({ day_of_week: 1, period_number: index + 1, start_time: `0${8 + index}:00`, end_time: `0${9 + index}:00` })),
    entries: Array.from({ length: 7 }, (_, index) => ({
      id: `entry-${index}`, day_of_week: index + 1, period_number: 1, period_count: 1,
      subject_name: 'Advanced Computational Engineering and Applied Systems', branch_name: 'North Campus Engineering',
      section_name: `Section ${index + 1}`, classroom: `Laboratory Room ${index + 1}`, start_time: '08:00', end_time: '09:00',
    })),
    conflicts: [{ first_entry_id: 'entry-0', second_entry_id: 'entry-1' }],
  }
  const { doc, prepared, pageCount, subjectFontSize, detailFontSize, bodyHeight, contentHeight } = await createFacultyTimetablePdfDocument(data, { collegeName: 'Example College of Technology' })
  assert.ok(Math.abs(doc.internal.pageSize.getWidth() - 297) < 0.1)
  assert.ok(Math.abs(doc.internal.pageSize.getHeight() - 210) < 0.1)
  assert.equal(pageCount, 1)
  assert.equal(doc.internal.pages.length - 1, 1)
  assert.ok(subjectFontSize >= 4.5)
  assert.ok(detailFontSize >= 6.5, `dense sample details should stay readable (got ${detailFontSize} pt)`)
  assert.ok(contentHeight <= bodyHeight)
  const conflictedCell = prepared.rows.flatMap((row) => row.cells).find((cell) => cell.id === 'entry-0')
  assert.equal(conflictedCell.hasConflict, true)
  assert.equal(conflictedCell.kind, 'class')
  const pdf = doc.output('arraybuffer')
  assert.ok(pdf.byteLength > 5000, 'actual generated PDF should contain the complete timetable')
})
