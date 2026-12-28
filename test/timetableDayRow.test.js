import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { TimetableDayRow } from '../src/components/TimetableDayRow.js'
import { buildTimetableColumns } from '../src/utils/timetableColumns.js'

const SECTION_ID = 'section-general'

function entry(overrides = {}) {
  return {
    section_id: SECTION_ID,
    day_of_week: 1,
    period_number: 1,
    period_count: 1,
    activity_type: 'normal',
    subject_code: 'DBMS',
    subject_name: 'Database Systems',
    faculty_name: 'Ravi',
    room_name: 'Lab 1',
    ...overrides,
  }
}

function render(entries, periodNumbers = [1, 2, 3, 4]) {
  const periods = periodNumbers.map((period_number) => ({ period_number }))
  return renderToStaticMarkup(createElement(TimetableDayRow, {
    day: 'Monday', dayNumber: 1, sectionId: SECTION_ID, entries, periods,
  }))
}

function tdCells(markup) {
  return [...markup.matchAll(/<td\b([^>]*)>([\s\S]*?)<\/td>/g)]
    .map(([, attributes, content]) => ({ attributes, content }))
}

test('renders a two-period subject in one cell and keeps the following period aligned', () => {
  const markup = render([
    entry({ period_count: 2 }),
    entry({ period_number: 3, subject_code: 'OS', subject_name: 'Operating Systems', period_count: 1 }),
  ])
  const cells = tdCells(markup)

  assert.equal(cells.length, 3)
  assert.match(cells[0].attributes, /colSpan="2"/)
  assert.match(cells[0].content, /Database Systems/)
  assert.match(cells[0].content, /P1–P2/)
  assert.match(cells[1].attributes, /data-period-start="3"/)
  assert.doesNotMatch(markup, /Continued/)
})

test('renders a three-period subject in one cell with its details only once', () => {
  const markup = render([entry({ period_count: 3 })])
  const cells = tdCells(markup)

  assert.equal(cells.length, 2)
  assert.match(cells[0].attributes, /colSpan="3"/)
  assert.equal((markup.match(/Database Systems/g) ?? []).length, 1)
  assert.equal((markup.match(/Faculty: Ravi/g) ?? []).length, 1)
  assert.equal((markup.match(/Room: Lab 1/g) ?? []).length, 1)
  assert.match(cells[0].content, /P1–P3/)
  assert.match(cells[1].attributes, /data-period-start="4"/)
  assert.doesNotMatch(markup, /Continued/)
})

test('does not merge adjacent unrelated assignments with matching names', () => {
  const markup = render([
    entry({ subject_id: 'first', subject_name: 'Topics', period_count: 1 }),
    entry({ subject_id: 'second', period_number: 2, subject_name: 'Topics', period_count: 1 }),
  ])
  const cells = tdCells(markup)

  assert.equal(cells.length, 4)
  assert.doesNotMatch(markup, /colSpan="[2-9]/)
  assert.equal((markup.match(/<strong>Topics<\/strong>/g) ?? []).length, 2)
})

test('renders Library, No Class, Seminar and single-period subjects without merging', () => {
  const activities = [
    entry({ period_number: 1, period_count: 1, activity_type: 'library', subject_name: 'Library' }),
    entry({ period_number: 2, period_count: 1, activity_type: 'no_class', subject_name: 'No Class' }),
    entry({ period_number: 3, period_count: 1, activity_type: 'seminar', subject_name: 'Seminar' }),
  ]
  const markup = render(activities, [1, 2, 3, 4])
  const cells = tdCells(markup)

  assert.equal(cells.length, 4)
  assert.match(cells[0].content, /<strong>Library<\/strong>/)
  assert.match(cells[1].content, /<strong>No Class<\/strong>/)
  assert.match(cells[2].content, /<strong>Seminar<\/strong>/)
  assert.equal(cells[3].content, '')
  assert.doesNotMatch(markup, /colSpan="[2-9]/)
  assert.doesNotMatch(markup, /Continued/)
})

test('renders a single-period subject as one ordinary cell', () => {
  const markup = render([entry({ period_count: 1 })], [1, 2])
  const cells = tdCells(markup)

  assert.equal(cells.length, 2)
  assert.doesNotMatch(cells[0].attributes, /colSpan=/)
  assert.match(cells[0].content, /Database Systems/)
  assert.match(cells[0].content, /Faculty: Ravi/)
  assert.match(cells[0].content, /Room: Lab 1/)
})

test('includes each configured break in chronological columns with its saved times', () => {
  const columns = buildTimetableColumns([
    { day_of_week: 1, period_number: 5, start_time: '13:00', end_time: '14:00' },
    { day_of_week: 1, period_number: 1, start_time: '08:00', end_time: '09:00' },
    { day_of_week: 2, period_number: 1, start_time: '08:00', end_time: '09:00' },
    { day_of_week: 1, period_number: 3, start_time: '10:00', end_time: '11:00' },
  ], [
    { day_of_week: 1, period_number: 2, start_time: '09:00', end_time: '09:15' },
    { day_of_week: 2, period_number: 2, start_time: '09:00', end_time: '09:15' },
    { day_of_week: 1, period_number: 4, start_time: '11:00', end_time: '11:45' },
  ])

  assert.deepEqual(columns.map(({ period_number, is_break }) => [period_number, is_break]), [
    [1, false], [2, true], [3, false], [4, true], [5, false],
  ])
  assert.deepEqual(columns.filter((column) => column.is_break).map(({ start_time, end_time }) => [start_time, end_time]), [
    ['09:00', '09:15'], ['11:00', '11:45'],
  ])
})

test('renders breaks only on their configured days without spanning rows', () => {
  const periods = buildTimetableColumns([
    { day_of_week: 1, period_number: 1, start_time: '08:00', end_time: '09:00' },
    { day_of_week: 1, period_number: 3, start_time: '10:00', end_time: '11:00' },
    { day_of_week: 1, period_number: 4, start_time: '11:00', end_time: '12:00' },
    { day_of_week: 1, period_number: 5, start_time: '12:00', end_time: '13:00' },
  ], [
    { day_of_week: 1, period_number: 2, start_time: '09:00', end_time: '10:00' },
  ])
  const monday = renderToStaticMarkup(createElement(TimetableDayRow, {
    day: 'Monday', dayNumber: 1, sectionId: SECTION_ID, periods,
    entries: [
      entry({ period_number: 1, period_count: 1 }),
      entry({ period_number: 3, period_count: 2, subject_name: 'Two Period Lab' }),
      entry({ period_number: 5, period_count: 1, subject_name: 'Next Subject' }),
    ],
  }))
  const tuesday = renderToStaticMarkup(createElement(TimetableDayRow, {
    day: 'Tuesday', dayNumber: 2, sectionId: SECTION_ID, periods,
    entries: [],
  }))
  const cells = tdCells(monday)

  assert.equal((monday.match(/class="timetable-break-column"/g) ?? []).length, 1)
  assert.doesNotMatch(monday, /rowSpan=/)
  assert.match(monday, /BREAK/)
  assert.match(monday, /09:00–10:00/)
  assert.equal((tuesday.match(/timetable-break-column/g) ?? []).length, 0)
  assert.match(cells[2].attributes, /colSpan="2"/)
  assert.match(cells[3].attributes, /data-period-start="5"/)
  assert.doesNotMatch(cells[2].content, /BREAK/)
})

test('a teaching span never consumes a break column', () => {
  const periods = buildTimetableColumns([
    { period_number: 1, start_time: '08:00', end_time: '09:00' },
    { period_number: 3, start_time: '10:00', end_time: '11:00' },
  ], [{ period_number: 2, start_time: '09:00', end_time: '10:00' }])
  const markup = renderToStaticMarkup(createElement(TimetableDayRow, {
    day: 'Monday', dayNumber: 1, sectionId: SECTION_ID,
    entries: [entry({ period_number: 1, period_count: 2 })], periods,
    showBreakCells: true, dayCount: 6,
  }))
  const cells = tdCells(markup)

  assert.doesNotMatch(cells[0].attributes, /colSpan=/)
  assert.match(cells[1].attributes, /timetable-break-column/)
})

test('long subject, faculty and classroom names remain present and cells wrap without clipping', async () => {
  const longSubject = 'Advanced Distributed Database Systems and Applications'
  const longFaculty = 'Professor Ravi Kumar with a very long department title'
  const longRoom = 'Advanced Computing and Distributed Systems Laboratory 204'
  const markup = render([entry({
    subject_name: longSubject,
    faculty_name: longFaculty,
    room_name: longRoom,
    period_count: 2,
  })])
  const css = await readFile(new URL('../src/styles/timetable.css', import.meta.url), 'utf8')

  assert.ok(markup.includes(longSubject))
  assert.ok(markup.includes(longFaculty))
  assert.ok(markup.includes(longRoom))
  assert.match(css, /overflow-wrap:\s*anywhere/)
  assert.match(css, /word-break:\s*normal/)
  assert.match(css, /box-sizing:\s*border-box/)
  assert.doesNotMatch(css, /\.timetable-preview-grid td\s*\{[^}]*[;{]\s*height\s*:/s)
  assert.doesNotMatch(css, /text-overflow\s*:\s*ellipsis/)
})
