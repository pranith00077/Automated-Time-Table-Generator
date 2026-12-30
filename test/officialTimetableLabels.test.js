import assert from 'node:assert/strict'
import test from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'

test('CSE and Mechanical official previews show abbreviations in cells and full subject data below', async () => {
  const vite = await createServer({
    configFile: false,
    root: process.cwd(),
    plugins: [react()],
    logLevel: 'silent',
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true },
    appType: 'custom',
  })
  try {
    const { OfficialTimetable } = await vite.ssrLoadModule('/src/components/OfficialTimetable.jsx')
    const fixtures = [
      { branch_name: 'CSE', class_count: 6, subject_code: 'CS301', subject_name: 'Artificial Intelligence and Machine Learning', abbreviation: 'AIML', faculty_name: 'CSE Faculty' },
      { branch_name: 'Mechanical', class_count: 7, subject_code: 'ME402', subject_name: 'Manufacturing Processes Laboratory', abbreviation: 'MPL-LAB', faculty_name: 'Mechanical Faculty' },
    ]

    for (const fixture of fixtures) {
      const entry = {
        ...fixture, subject_id: fixture.subject_code, faculty_id: `faculty-${fixture.branch_name}`,
        room_name: 'Room A', section_id: 'section-1', day_of_week: 1, period_number: 1, period_count: 1, activity_type: 'normal',
      }
      const markup = renderToStaticMarkup(React.createElement(OfficialTimetable, {
        section: { section_id: 'section-1', branch_name: fixture.branch_name, section_name: 'A' },
        entries: [entry], periods: [
          { period_number: 1, slot_order: 1, start_time: '09:00', end_time: '10:00', is_break: false },
          { period_number: 2, slot_order: 2, start_time: '10:00', end_time: '11:00', is_break: false },
          { period_number: null, slot_order: 3, start_time: '11:00', end_time: '11:15', is_break: true },
          { period_number: 3, slot_order: 4, start_time: '11:15', end_time: '12:15', is_break: false },
          { period_number: 4, slot_order: 5, start_time: '12:15', end_time: '13:15', is_break: false },
          { period_number: 5, slot_order: 6, start_time: '13:15', end_time: '14:30', is_break: false },
          { period_number: 6, slot_order: 7, start_time: '14:30', end_time: '15:45', is_break: false },
          ...(fixture.class_count === 7 ? [{ period_number: 7, slot_order: 8, start_time: '15:45', end_time: '17:00', is_break: false }] : []),
        ],
        academicYear: '2026-2027', crcName: `${fixture.branch_name} CRC`,
        subjectDetails: new Map([[entry.subject_id, { abbreviation: fixture.abbreviation }]]),
        facultyDetails: new Map(),
      }))
      const schedule = markup.slice(markup.indexOf('official-schedule'), markup.indexOf('official-subjects'))
      const header = schedule.slice(schedule.indexOf('<thead>'), schedule.indexOf('</thead>'))
      const details = markup.slice(markup.indexOf('official-subjects'))
      assert.ok(schedule.includes(`<strong>${fixture.abbreviation}</strong>`), `${fixture.branch_name} grid abbreviation`)
      assert.ok(!schedule.includes(fixture.subject_code), `${fixture.branch_name} grid excludes subject code`)
      assert.ok(!schedule.includes(fixture.faculty_name), `${fixture.branch_name} grid excludes faculty name`)
      assert.ok(!schedule.includes(fixture.subject_name), `${fixture.branch_name} grid excludes full subject name`)
      assert.ok(schedule.includes('Room: Room A'), `${fixture.branch_name} grid keeps room information`)
      assert.equal((schedule.match(/Class [1-7]/g) ?? []).length, fixture.class_count, `${fixture.branch_name} teaching class count`)
      assert.ok(schedule.includes('BREAK'), `${fixture.branch_name} break label`)
      assert.ok(schedule.includes('9:00–10:00 AM'), `${fixture.branch_name} morning range`)
      assert.ok(schedule.includes('11:15 AM–12:15 PM'), `${fixture.branch_name} AM to PM transition`)
      assert.ok(schedule.includes('12:15–1:15 PM'), `${fixture.branch_name} afternoon range`)
      assert.ok(!/\b1[3-9]:\d{2}\b/.test(header), `${fixture.branch_name} preview header excludes 24-hour times`)
      assert.ok(details.includes(fixture.subject_code), `${fixture.branch_name} details preserve subject code`)
      assert.ok(details.includes(fixture.subject_name), `${fixture.branch_name} details preserve full subject name`)
      assert.ok(details.includes(fixture.faculty_name), `${fixture.branch_name} details preserve faculty name`)
      const masthead = markup.slice(markup.indexOf('official-title-row'), markup.indexOf('official-schedule'))
      assert.ok(masthead.includes(`CRC: ${fixture.branch_name} CRC`), `${fixture.branch_name} CRC appears in header`)
      assert.ok(!schedule.includes(`${fixture.branch_name} CRC`), `${fixture.branch_name} CRC stays outside the grid`)
      assert.ok(masthead.includes('Class: Room A'), `${fixture.branch_name} header labels the room as Class`)
      assert.ok(!masthead.includes('Lecture Hall:'), `${fixture.branch_name} header omits the Lecture Hall label`)
    }
  } finally {
    await vite.close()
  }
})

test('official lab preview hides faculty from cells and keeps primary and assistants in details', async () => {
  const vite = await createServer({
    configFile: false,
    root: process.cwd(),
    plugins: [react()],
    logLevel: 'silent',
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true },
    appType: 'custom',
  })
  try {
    const { OfficialTimetable } = await vite.ssrLoadModule('/src/components/OfficialTimetable.jsx')
    const entry = {
      subject_id: 'lab-1', subject_code: 'CSL01', subject_name: 'AI Laboratory', abbreviation: 'AI-LAB', subject_type: 'lab',
      faculty_id: 'primary-1', faculty_name: 'Primary Faculty', assistant_faculty: [
        { faculty_id: 'assistant-1', faculty_name: 'Assistant Faculty' },
        { faculty_id: 'assistant-2', faculty_name: 'Second Assistant' },
      ],
      room_name: 'Computer Lab 1',
      section_id: 'section-1', day_of_week: 1, period_number: 1, period_count: 1, activity_type: 'normal',
    }
    const markup = renderToStaticMarkup(React.createElement(OfficialTimetable, {
      section: { section_id: 'section-1', branch_name: 'CSE', section_name: 'A' }, entries: [entry],
      periods: [{ period_number: 1, slot_order: 1, start_time: '09:00', end_time: '10:00', is_break: false }],
      academicYear: '2026-2027', subjectDetails: new Map([[entry.subject_id, { abbreviation: 'AI-LAB' }]]), facultyDetails: new Map(),
    }))
    const schedule = markup.slice(markup.indexOf('official-schedule'), markup.indexOf('official-subjects'))
    const details = markup.slice(markup.indexOf('official-subjects'))
    assert.ok(schedule.includes('AI-LAB'))
    assert.ok(!schedule.includes('Primary Faculty'))
    assert.ok(!schedule.includes('Assistant Faculty'))
    assert.ok(!schedule.includes('Second Assistant'))
    assert.ok(schedule.includes('Room: Computer Lab 1'))
    assert.ok(details.includes('Primary: Primary Faculty'))
    assert.ok(details.includes('Assistants: Assistant Faculty'))
    assert.ok(details.includes('Second Assistant'))
  } finally {
    await vite.close()
  }
})

test('official timetable shows a clear placeholder when no CRC is assigned', async () => {
  const vite = await createServer({
    configFile: false, root: process.cwd(), plugins: [react()], logLevel: 'silent',
    optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true }, appType: 'custom',
  })
  try {
    const { OfficialTimetable } = await vite.ssrLoadModule('/src/components/OfficialTimetable.jsx')
    const markup = renderToStaticMarkup(React.createElement(OfficialTimetable, {
      section: { section_id: 'section-1', branch_name: 'CSE' }, entries: [], periods: [], academicYear: '2026-2027',
    }))
    const header = markup.slice(markup.indexOf('official-title-row'), markup.indexOf('official-schedule'))
    assert.ok(header.includes('CRC: Not assigned'))
  } finally {
    await vite.close()
  }
})
