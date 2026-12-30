import assert from 'node:assert/strict'
import test from 'node:test'
import { createFacultyTimetablePdfDocument, prepareFacultyTimetablePdf } from './facultyTimetablePdf.js'

test('prepares faculty PDF rows with breaks, free periods, period timing, and multi-period duration', () => {
  const data = {
    academic_year: { name: '2026–2027' }, year_of_study: 2, semester_number: 2, faculty: { full_name: 'A. Faculty' },
    periods: [
      { day_of_week: 1, period_number: 1, start_time: '09:00', end_time: '10:00' },
      { day_of_week: 1, period_number: 2, start_time: '10:00', end_time: '10:15', is_break: true },
      { day_of_week: 1, period_number: 3, start_time: '10:15', end_time: '11:15' },
    ],
    entries: [{ day_of_week: 1, period_number: 1, period_count: 2, subject_name: 'Physics', branch_name: 'North', section_name: 'A', classroom: 'R1', start_time: '09:00', end_time: '11:15' }],
  }
  const prepared = prepareFacultyTimetablePdf(data, { collegeName: 'College' })
  assert.equal(prepared.collegeName, 'College')
  assert.equal(prepared.semesterNumber, 2)
  assert.equal(prepared.yearOfStudy, 2)
  assert.equal(prepared.rows[0].cells[0].subject_name, 'Physics')
  assert.equal(prepared.rows[0].cells[0].branch_name, 'North')
  assert.equal(prepared.rows[0].cells[0].period_count, 2)
  assert.equal(prepared.rows[0].cells[1].kind, 'break')
  assert.equal(prepared.rows[0].cells[2].kind, 'free')
  assert.equal(prepared.columns[0].start_time, '09:00')
  assert.equal(prepared.columns[0].timing, '9:00–10:00 AM')
  assert.equal(prepared.columns[1].timing, '10:00–10:15 AM')
  assert.equal(prepared.columns[2].timing, '10:15–11:15 AM')
})

test('PDF output labels the selected academic period and includes only the filtered entries', async () => {
  const { doc, prepared } = await createFacultyTimetablePdfDocument({
    academic_year: { name: '2026-2027' }, year_of_study: 2, semester_number: 2, faculty: { full_name: 'Selected Faculty' },
    periods: [{ day_of_week: 1, period_number: 1, start_time: '09:00', end_time: '10:00' }],
    entries: [{ id: 'sem2', day_of_week: 1, period_number: 1, period_count: 1, subject_name: 'Semester Two Subject' }],
  })
  const pdfText = doc.internal.pages[1].join('')
  assert.equal(prepared.semesterNumber, 2)
  assert.match(pdfText, /Academic session: 2026-2027.*2nd Year.*Semester 2/)
  assert.match(pdfText, /Semester Two Subject/)
  assert.doesNotMatch(pdfText, /Semester One Subject/)
})

test('downloaded faculty PDFs use abbreviations for CSE and Mechanical cells with full-name fallback', async () => {
  const data = {
    academic_year: { name: '2026-2027' }, faculty: { full_name: 'Faculty' },
    periods: [{ day_of_week: 1, period_number: 1, start_time: '09:00', end_time: '10:00' }],
    entries: [
      { id: 'cse', day_of_week: 1, period_number: 1, period_count: 1, branch_name: 'CSE', section_name: 'CSE A', subject_name: 'Artificial Intelligence and Machine Learning', abbreviation: 'AIML' },
      { id: 'mech', day_of_week: 2, period_number: 1, period_count: 1, branch_name: 'Mechanical', section_name: 'ME A', subject_name: 'Manufacturing Processes Laboratory', abbreviation: 'MPL-LAB' },
      { id: 'fallback', day_of_week: 3, period_number: 1, period_count: 1, subject_name: 'Operating Systems', abbreviation: ' ' },
    ],
  }
  const { doc, prepared } = await createFacultyTimetablePdfDocument(data)
  const pageText = doc.internal.pages[1].join('')
  assert.match(pageText, /\(AIML\) Tj/)
  assert.match(pageText, /\(MPL-LAB\) Tj/)
  assert.match(pageText, /\(Operating Systems\) Tj/)
  assert.match(pageText, /\(9:00.(?:10:00 AM)\) Tj/)
  assert.doesNotMatch(pageText, /Artificial Intelligence and Machine Learning|Manufacturing Processes Laboratory/)
  assert.equal(prepared.rows[0].cells[0].abbreviation, 'AIML')
  assert.equal(prepared.rows[1].cells[0].abbreviation, 'MPL-LAB')
})

test('faculty PDF cells keep subject and room details without lab faculty names', async () => {
  const { doc } = await createFacultyTimetablePdfDocument({
    academic_year: { name: '2026-2027' }, faculty: { full_name: 'Selected Faculty' },
    periods: [{ day_of_week: 1, period_number: 1, start_time: '09:00', end_time: '10:00' }],
    entries: [{
      id: 'lab-entry', subject_id: 'lab-1', subject_type: 'lab', day_of_week: 1, period_number: 1, period_count: 1,
      subject_name: 'Data Systems Laboratory', abbreviation: 'DSL-LAB', classroom: 'Lab R1',
      primary_faculty_name: 'Primary Professor', assistant_faculty: [{ faculty_name: 'Assistant Professor' }],
      faculty_role: 'Assistant Faculty', branch_name: 'CSE', section_name: 'A',
    }],
  })
  const operations = doc.internal.pages[1].join('\n')
  assert.match(operations, /\(DSL-LAB\) Tj/)
  assert.match(operations, /\(Room Lab R1\) Tj/)
  assert.match(operations, /\(Your role: Assistant Faculty\) Tj/)
  assert.doesNotMatch(operations, /Primary Professor|Assistant Professor/)
})

test('faculty PDFs keep CSE six-class and Mechanical seven-class 12-hour headers around breaks', async () => {
  const fixtures = [{ branch: 'CSE', classCount: 6 }, { branch: 'Mechanical', classCount: 7 }]
  const ranges = [
    ['09:00', '10:00'], ['10:00', '11:00'], ['11:15', '12:15'],
    ['12:15', '13:15'], ['13:15', '14:30'], ['14:30', '15:45'], ['15:45', '17:00'],
  ]
  for (const fixture of fixtures) {
    const periods = ranges.slice(0, fixture.classCount).map(([start_time, end_time], index) => ({
      day_of_week: 1, period_number: index + 1, slot_order: index < 2 ? index + 1 : index + 2, start_time, end_time,
    }))
    periods.splice(2, 0, { day_of_week: 1, period_number: null, slot_order: 3, start_time: '11:00', end_time: '11:15', is_break: true })
    const { doc, prepared } = await createFacultyTimetablePdfDocument({
      academic_year: { name: '2026-2027' }, faculty: { full_name: `${fixture.branch} Faculty` }, periods,
      entries: [{ id: 'entry', subject_id: 'subject', day_of_week: 1, period_number: 1, period_count: 1, subject_name: 'Subject', abbreviation: 'SUB' }],
    })
    const operations = doc.internal.pages[1].join('')
    assert.deepEqual(prepared.columns.map((column) => column.label), [
      'Class 1', 'Class 2', 'BREAK', ...Array.from({ length: fixture.classCount - 2 }, (_, index) => `Class ${index + 3}`),
    ])
    assert.match(operations, /\(11:15 AM.12:15 PM\) Tj/)
    assert.match(operations, fixture.classCount === 7 ? /\(Class 7\) Tj/ : /\(Class 6\) Tj/)
    assert.doesNotMatch(operations, /\b1[3-9]:\d{2}\b/)
  }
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
  assert.deepEqual(prepared.columns.map((column) => column.label), ['Class 1', 'Class 2', 'BREAK', 'Class 3', 'BREAK', 'Class 4'])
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
