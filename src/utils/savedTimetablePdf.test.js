import assert from 'node:assert/strict'
import test from 'node:test'
import { buildTimetableColumns } from './timetableColumns.js'
import { configuredBlocksPerDay, createSavedTimetablePdfDocument, downloadSavedTimetablePdf, prepareSavedTimetablePdf, savedRunPdfScheduleContext } from './savedTimetablePdf.js'

const sectionId = 'section-a'

function savedRun() {
  return {
    academic_year_name: '2026–2027',
    sections: [{ section_id: sectionId, section_name: 'Section A', branch_name: 'CSE', year_of_study: 3, semester_number: 5 }],
    teaching_slots: [
      { day_of_week: 1, period_number: 1, start_time: '09:00', end_time: '10:00' },
      { day_of_week: 1, period_number: 2, start_time: '10:00', end_time: '11:00' },
      { day_of_week: 1, period_number: 3, start_time: '11:15', end_time: '12:15' },
    ],
    break_slots: [{ day_of_week: 1, period_number: 9, start_time: '11:00', end_time: '11:15' }],
    entries: [
      { section_id: sectionId, day_of_week: 1, period_number: 1, period_count: 2, subject_name: 'Database Systems Lab', subject_code: 'CS301', subject_type: 'lab', faculty_name: 'Ravi Kumar', assistant_faculty: [{ faculty_name: 'Assistant Kumar' }], room_name: 'Computing Lab 1', activity_type: 'normal' },
      { section_id: sectionId, day_of_week: 1, period_number: 3, period_count: 1, subject_name: 'Library', activity_type: 'library' },
      { section_id: sectionId, day_of_week: 2, period_number: 3, period_count: 1, subject_name: 'Seminar', activity_type: 'seminar' },
      { section_id: sectionId, day_of_week: 3, period_number: 3, period_count: 1, subject_name: 'No Class', activity_type: 'no_class' },
      { section_id: sectionId, day_of_week: 4, period_number: 2, period_count: 1, subject_name: 'Project Review', custom_activity_id: 'custom-1', custom_activity_name: 'Project Review', activity_type: 'seminar' },
    ],
  }
}

test('saved timetable PDF cells keep room details but omit primary and assistant faculty names', async () => {
  const result = prepareSavedTimetablePdf(savedRun(), { collegeName: 'Example College' })
  assert.equal(result.collegeName, 'Example College')
  assert.equal(result.academicYear, '2026–2027')
  const section = result.sections[0]
  assert.equal(section.branchName, 'CSE')
  assert.equal(section.sectionName, 'Section A')
  assert.equal(section.yearOfStudy, 3)
  assert.equal(section.semester, 5)
  assert.deepEqual(section.columns.map((column) => column.label), ['Class 1', 'Class 2', 'BREAK', 'Class 3'])
  assert.equal(section.columns[0].timing, '9:00-10:00 AM')
  assert.deepEqual(section.rows[0].cells[0], {
    title: 'Database Systems Lab',
    faculty: '',
    classroom: 'Room: Computing Lab 1',
    periodRange: 'Class 1-Class 2',
    activityType: 'normal',
    spanColumns: 2,
  })
  assert.equal(section.rows[0].cells[1].continuation, true)
  assert.equal(section.rows[0].cells[2].title, 'BREAK')
  assert.equal(section.rows[0].cells[3].title, 'Library')
  assert.equal(section.rows[1].cells[3].title, 'Seminar')
  assert.equal(section.rows[2].cells[3].title, 'No Class')
  assert.equal(section.rows[3].cells[1].title, 'Project Review')
  assert.equal(section.rows[3].cells[1].activityType, 'custom')
  const { doc } = await createSavedTimetablePdfDocument(savedRun())
  const operations = doc.internal.pages.flat().join('\n')
  assert.match(operations, /\(Room: Computing Lab 1\) Tj/)
  assert.doesNotMatch(operations, /Ravi Kumar|Assistant Kumar/)
})

test('saved timetable PDF merges consecutive custom activity slots into one cell', () => {
  const run = savedRun()
  run.teaching_slots = [
    { day_of_week: 1, period_number: 1, start_time: '09:30', end_time: '10:30' },
    { day_of_week: 1, period_number: 2, start_time: '10:30', end_time: '11:30' },
    { day_of_week: 1, period_number: 3, start_time: '11:30', end_time: '12:30' },
  ]
  run.break_slots = []
  run.entries = [1, 2, 3].map((period) => ({
    section_id: sectionId,
    day_of_week: 1,
    period_number: period,
    period_count: 1,
    subject_name: 'Workshop',
    activity_type: 'seminar',
    custom_activity_id: 'custom-workshop',
    custom_activity_name: 'Workshop',
  }))

  const prepared = prepareSavedTimetablePdf(run)
  const cells = prepared.sections[0].rows[0].cells

  assert.equal(cells[0].title, 'Workshop')
  assert.equal(cells[0].spanColumns, 3)
  assert.equal(cells[0].activityType, 'custom')
  assert.match(cells[0].timing, /9:30/)
  assert.match(cells[0].timing, /12:30/)
  assert.deepEqual(cells.slice(1).map((cell) => cell.continuation), [true, true])
})

test('keeps every configured day and the final period, spanning multi-period entries like the preview', async () => {
  const run = savedRun()
  run.version_number = 4
  run.teaching_slots = Array.from({ length: 7 }, (_, index) => ({
    day_of_week: 1,
    period_number: index + 1,
    slot_order: index + 1,
    start_time: `${String(8 + index).padStart(2, '0')}:00`,
    end_time: `${String(9 + index).padStart(2, '0')}:00`,
  }))
  run.teaching_slots.push({ day_of_week: 7, period_number: 7, slot_order: 7, start_time: '14:00', end_time: '15:00' })
  run.entries = [
    { section_id: sectionId, day_of_week: 1, period_number: 6, period_count: 2, subject_name: 'Final Period Subject', faculty_name: 'Final Period Faculty', room_code: 'R7', activity_type: 'normal' },
    { section_id: sectionId, day_of_week: 7, period_number: 7, period_count: 1, subject_name: 'Sunday Period Seven', activity_type: 'normal' },
  ]

  const prepared = prepareSavedTimetablePdf(run)
  const section = prepared.sections[0]
  assert.equal(section.rows.length, 7)
  assert.equal(section.columns.find((column) => column.label === 'Class 7')?.label, 'Class 7')
  assert.equal(section.rows[0].cells[5].title, 'Final Period Subject')
  assert.equal(section.rows[0].cells[5].spanColumns, 2)
  assert.equal(section.rows[0].cells[6].continuation, true)
  assert.equal(section.rows[6].cells[6].title, 'Sunday Period Seven')

  const { doc, pageLayouts } = await createSavedTimetablePdfDocument(run)
  const pdfBytes = new Uint8Array(doc.output('arraybuffer'))
  assert.equal(new TextDecoder().decode(pdfBytes.slice(0, 5)), '%PDF-')
  assert.equal(doc.internal.pageSize.getWidth() > doc.internal.pageSize.getHeight(), true)
  const operations = doc.internal.pages.flat().join('\n')
  assert.match(operations, /\(Class 7\) Tj/)
  assert.match(operations, /\(2:00-3:00 PM\) Tj/)
  assert.doesNotMatch(operations, /\b1[3-9]:\d{2}\b/)
  assert.match(operations, /\(Final Period Subject\) Tj/)
  const renderedText = [...operations.matchAll(/\(([^)]*)\) Tj/g)].map((match) => match[1]).join(' ')
  assert.ok(renderedText.includes('Sunday Period Seven'))
  assert.match(operations, /\(2026-2027 - Version 4\) Tj/)
  const p7Page = pageLayouts.find((page) => page.columnLabels.includes('Class 7'))
  assert.ok(p7Page, 'P7 must be assigned to a rendered PDF page')
  assert.ok(p7Page.tableRight <= p7Page.pageWidth - 10 + 0.01, 'P7 page must stay within the right printable margin')
})

test('CSE and Mechanical saved PDFs display sequential labels and 12-hour timing through class 6 or 7', async () => {
  const fixtures = [{ branch: 'CSE', classCount: 6 }, { branch: 'Mechanical', classCount: 7 }]
  const ranges = [
    ['09:00', '10:00'], ['10:00', '11:00'], ['11:15', '12:15'],
    ['12:15', '13:15'], ['13:15', '14:30'], ['14:30', '15:45'], ['15:45', '17:00'],
  ]
  for (const fixture of fixtures) {
    const run = savedRun()
    run.sections[0].branch_name = fixture.branch
    run.teaching_slots = ranges.slice(0, fixture.classCount).map(([start_time, end_time], index) => ({
      day_of_week: 1, period_number: index + 1, slot_order: index < 2 ? index + 1 : index + 2, start_time, end_time,
    }))
    run.break_slots = [{ day_of_week: 1, period_number: null, slot_order: 3, start_time: '11:00', end_time: '11:15' }]
    run.entries = [{ section_id: sectionId, day_of_week: 1, period_number: 1, period_count: 1, subject_name: 'Subject', activity_type: 'normal' }]

    const prepared = prepareSavedTimetablePdf(run)
    assert.deepEqual(prepared.sections[0].columns.map((column) => column.label), [
      'Class 1', 'Class 2', 'BREAK', ...Array.from({ length: fixture.classCount - 2 }, (_, index) => `Class ${index + 3}`),
    ])
    assert.equal(prepared.sections[0].columns[0].timing, '9:00-10:00 AM')
    assert.equal(prepared.sections[0].columns[3].timing, '11:15 AM-12:15 PM')
    assert.equal(prepared.sections[0].columns[4].timing, '12:15-1:15 PM')

    const { doc } = await createSavedTimetablePdfDocument(run)
    const operations = doc.internal.pages.flat().join('\n')
    assert.match(operations, /\(Class 1\) Tj/)
    assert.match(operations, /\(11:15 AM-12:15 PM\) Tj/)
    assert.match(operations, fixture.classCount === 7 ? /\(Class 7\) Tj/ : /\(Class 6\) Tj/)
    assert.doesNotMatch(operations, /\b1[3-9]:\d{2}\b/)
  }
})

test('uses each saved branch snapshot and its exact times and breaks for PDF exports', async () => {
  for (const { branchName, periods } of [{ branchName: 'CSE', periods: 6 }, { branchName: 'Mechanical', periods: 7 }]) {
    const run = savedRun()
    run.sections[0].branch_name = branchName
    run.sections[0].branch_id = `branch-${branchName.toLowerCase()}`
    run.teaching_slots = Array.from({ length: periods }, (_, index) => ({
      day_of_week: 1,
      period_number: index + 1,
      slot_order: index + 1,
      start_time: `${String((branchName === 'CSE' ? 9 : 8) + index).padStart(2, '0')}:00`,
      end_time: `${String((branchName === 'CSE' ? 10 : 9) + index).padStart(2, '0')}:00`,
    }))
    run.break_slots = [{ day_of_week: 1, slot_order: 4, period_number: null, start_time: '12:00', end_time: '12:30' }]
    run.entries = [{
      section_id: sectionId,
      day_of_week: 1,
      period_number: periods,
      period_count: 1,
      subject_name: `${branchName} Final Period`,
      faculty_name: `${branchName} Faculty`,
      room_name: `${branchName} Room`,
      activity_type: 'normal',
    }]
    const previewColumns = buildTimetableColumns(run.teaching_slots, run.break_slots)
    const blocksPerDay = configuredBlocksPerDay(run.teaching_slots)
    const diagnosticContext = savedRunPdfScheduleContext(run, {
      branchId: run.sections[0].branch_id,
      branchName: run.sections[0].branch_name,
    })
    const { doc, prepared, pageLayouts } = await createSavedTimetablePdfDocument(run, { columns: previewColumns, blocksPerDay })
    const operations = doc.internal.pages.flat().join('\n')
    const text = [...operations.matchAll(/\(([^)]*)\) Tj/g)].map((match) => match[1]).join(' ')
    assert.ok(prepared.sections[0].columns.some((column) => column.label === `Class ${periods}`))
    assert.deepEqual(prepared.sections[0].columns.map((column) => column.label), previewColumns.map((column) => column.is_break ? 'BREAK' : `Class ${column.period_number}`))
    assert.ok(text.includes(`Class ${periods}`))
    assert.ok(text.includes(`${branchName} Final Period`))
    assert.ok(!text.includes(`${branchName} Faculty`))
    assert.ok(text.includes(`${branchName} Room`))
    assert.ok(pageLayouts.some((page) => page.columnLabels.includes(`Class ${periods}`)))
    assert.equal(prepared.blocksPerDay, periods)
    assert.equal(diagnosticContext.branch.id, `branch-${branchName.toLowerCase()}`)
    assert.equal(diagnosticContext.branch.name, branchName)
    assert.deepEqual(diagnosticContext.academicSetupTeachingSlots, run.teaching_slots.map((slot) => ({ ...slot, is_break: false })))
    assert.deepEqual(diagnosticContext.academicSetupBreakSlots, run.break_slots.map((slot) => ({ ...slot, is_break: true })))
    assert.equal(diagnosticContext.academicSetupTimeSlots[0].start_time, run.teaching_slots[0].start_time)
    assert.equal(diagnosticContext.academicSetupBlocksPerDay, periods)
  }
})

test('uses Academic Setup teaching-slot counts for 6, 7, and 8 blocks, preserving breaks and empty periods', async () => {
  for (const blocksPerDay of [6, 7, 8]) {
    const run = savedRun()
    run.teaching_slots = []
    run.break_slots = []
    let period = 0
    for (let slotOrder = 1; period < blocksPerDay; slotOrder += 1) {
      if (slotOrder === 3 || slotOrder === 5) {
        run.break_slots.push({ day_of_week: 1, slot_order: slotOrder, period_number: null, start_time: '11:00', end_time: '11:15' })
      } else {
        period += 1
        run.teaching_slots.push({
          day_of_week: 1,
          slot_order: slotOrder,
          period_number: period,
          start_time: `${String(8 + period).padStart(2, '0')}:00`,
          end_time: `${String(9 + period).padStart(2, '0')}:00`,
        })
      }
    }
    run.entries = [
      { section_id: sectionId, day_of_week: 1, period_number: 1, period_count: 1, subject_name: `P1 Subject ${blocksPerDay}`, faculty_name: 'First Faculty', room_name: 'Room One', activity_type: 'normal' },
      { section_id: sectionId, day_of_week: 1, period_number: blocksPerDay, period_count: 1, subject_name: `P${blocksPerDay} Subject`, faculty_name: 'Final Faculty', room_name: 'Final Room', activity_type: 'normal' },
    ]
    const previewColumns = buildTimetableColumns(run.teaching_slots, run.break_slots)
    const previewTeachingCount = previewColumns.filter((column) => !column.is_break).length
    const { doc, prepared, pageLayouts } = await createSavedTimetablePdfDocument(run, {
      columns: previewColumns,
      blocksPerDay: configuredBlocksPerDay(run.teaching_slots),
    })
    const operations = doc.internal.pages.flat().join('\n')
    const pdfText = [...operations.matchAll(/\(([^)]*)\) Tj/g)].map((match) => match[1]).join(' ')
    const labels = prepared.sections[0].columns.map((column) => column.label)
    assert.equal(previewTeachingCount, blocksPerDay)
    assert.equal(prepared.blocksPerDay, blocksPerDay)
    assert.equal(labels.filter((label) => label.startsWith('Class ')).length, blocksPerDay)
    assert.equal(labels[0], 'Class 1')
    assert.equal(labels.filter((label) => label.startsWith('Class ')).at(-1), `Class ${blocksPerDay}`)
    assert.equal(labels[2], 'BREAK')
    assert.equal(labels[4], 'BREAK')
    assert.equal(prepared.sections[0].rows[0].cells[1], null, `P2 should remain an empty cell for ${blocksPerDay} blocks`)
    assert.ok(pdfText.includes(`P${blocksPerDay}`))
    assert.ok(pdfText.includes(`P${blocksPerDay} Subject`))
    assert.ok(!pdfText.includes('Final Faculty'))
    assert.ok(pdfText.includes('Room: Final Room'))
    for (const day of ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']) {
      assert.ok(pdfText.includes(day), `${day} should appear on the one-page PDF`)
    }
    const finalPeriodPage = pageLayouts.find((page) => page.columnLabels.includes(`Class ${blocksPerDay}`))
    assert.ok(finalPeriodPage, `Class ${blocksPerDay} must have a rendered PDF page`)
    assert.equal(finalPeriodPage.pageNumber, 1, `Class ${blocksPerDay} should remain on the single landscape page`)
    assert.equal(doc.getNumberOfPages(), 1, `${blocksPerDay} configured teaching periods should fit on one landscape A4 page`)
    assert.ok(pageLayouts.every((page) => page.tableRight <= page.pageWidth - 10 + 0.01))
  }
})

test('PDF keeps a break on weekdays and the shifted Saturday P3 entry in its day-specific cell', async () => {
  const run = savedRun()
  run.teaching_slots.push(
    { day_of_week: 6, slot_order: 1, period_number: 1, start_time: '09:00', end_time: '10:00' },
    { day_of_week: 6, slot_order: 2, period_number: 2, start_time: '10:00', end_time: '11:30' },
    { day_of_week: 6, slot_order: 4, period_number: 3, start_time: '11:30', end_time: '12:30' },
  )
  run.teaching_slots[0].slot_order = 1
  run.teaching_slots[1].slot_order = 2
  run.teaching_slots[2].slot_order = 4
  run.break_slots[0].slot_order = 3
  run.teaching_slots.push(
    { day_of_week: 2, slot_order: 1, period_number: 1, start_time: '09:00', end_time: '10:00' },
    { day_of_week: 2, slot_order: 2, period_number: 2, start_time: '10:00', end_time: '11:00' },
  )
  run.break_slots.push({ day_of_week: 2, slot_order: 3, period_number: null, start_time: '11:00', end_time: '11:15' })
  run.entries.push({
    section_id: sectionId, day_of_week: 6, period_number: 3, period_count: 1,
    subject_name: 'Saturday Period Three', faculty_name: 'Saturday Faculty', room_name: 'Saturday Room', activity_type: 'normal',
  })
  const prepared = prepareSavedTimetablePdf(run)
  assert.equal(prepared.sections[0].rows[0].cells[2].title, 'BREAK')
  assert.equal(prepared.sections[0].rows[5].cells[2], null)
  assert.equal(prepared.sections[0].rows[5].cells[3].title, 'Saturday Period Three')
  assert.equal(prepared.sections[0].rows[5].cells[3].timing, '11:30 AM-12:30 PM')
  const { doc, pageLayouts } = await createSavedTimetablePdfDocument(run)
  const operations = doc.internal.pages.flat().join('\n')
  assert.equal(doc.getNumberOfPages(), 1)
  const renderedText = [...operations.matchAll(/\(([^)]*)\) Tj/g)].map((match) => match[1]).join(' ')
  assert.ok(renderedText.includes('Saturday Period Three'))
  assert.equal((operations.match(/\(BREAK\) Tj/g) || []).length, 3, 'the header and the two configured daily breaks should render')
  assert.ok(pageLayouts[0].columnLabels.includes('BREAK'))
})

test('does not save a PDF when its branch became stale during generation', async () => {
  await assert.rejects(
    downloadSavedTimetablePdf(savedRun(), { isCurrent: () => false }),
    /selected branch changed/i,
  )
})

test('reports actual PDF inputs, page headers, P7 position, and printable boundaries before download', async () => {
  const run = savedRun()
  run.id = 'run-diagnostics-1'
  run.teaching_slots = []
  run.break_slots = []
  let teachingPeriod = 0
  for (let slotOrder = 1; teachingPeriod < 7; slotOrder += 1) {
    if (slotOrder === 3 || slotOrder === 5) {
      run.break_slots.push({ day_of_week: 1, slot_order: slotOrder, period_number: null, start_time: '11:30', end_time: '11:45' })
    } else {
      teachingPeriod += 1
      run.teaching_slots.push({ day_of_week: 1, slot_order: slotOrder, period_number: teachingPeriod, start_time: '09:00', end_time: '10:00' })
    }
  }
  const previewColumns = buildTimetableColumns(run.teaching_slots, run.break_slots)
  let capturedReport = null
  let currentChecks = 0
  await assert.rejects(downloadSavedTimetablePdf(run, {
    columns: previewColumns,
    blocksPerDay: 7,
    diagnosticContext: {
      branch: { id: 'branch-cse', name: 'CSE' },
      academicSetupTimeSlots: run.teaching_slots,
      academicSetupTeachingSlots: run.teaching_slots,
      academicSetupBreakSlots: run.break_slots,
      academicSetupBlocksPerDay: 7,
    },
    isCurrent: () => ++currentChecks === 1,
    onDiagnostics: (report) => { capturedReport = report },
  }), /selected branch changed/i)

  assert.equal(capturedReport.branch.name, 'CSE')
  assert.equal(capturedReport.saved_timetable_run_id, run.id)
  assert.equal(capturedReport.configured_teaching_period_count, 7)
  assert.deepEqual(capturedReport.preview_period_headers, capturedReport.pdf_generator_input_period_headers)
  assert.ok(capturedReport.pdf_page_count >= 1)
  assert.equal(capturedReport.p7_included_in_final_pdf_layout, true)
  assert.equal(capturedReport.p7_header_text_in_pdf_document, true)
  const p7Layout = capturedReport.pages.flatMap((page) => page.columns).find((column) => column.label === 'Class 7')
  assert.ok(p7Layout)
  assert.ok(p7Layout.right <= capturedReport.pages[0].pageWidth - 10 + 0.01)
  assert.equal(capturedReport.pdf_page_count, 1)
  assert.deepEqual(capturedReport.pages[0].columnLabels, ['Class 1', 'Class 2', 'BREAK', 'Class 3', 'BREAK', 'Class 4', 'Class 5', 'Class 6', 'Class 7'])
})

test('rejects missing or empty saved timetable content instead of preparing a blank PDF', () => {
  assert.throws(() => prepareSavedTimetablePdf(null), /no entries/i)
  assert.throws(() => prepareSavedTimetablePdf({ ...savedRun(), entries: [] }), /no entries/i)
})

test('rejects a saved timetable with unavailable section or period data', () => {
  assert.throws(() => prepareSavedTimetablePdf({ ...savedRun(), sections: [] }), /section details/i)
  assert.throws(() => prepareSavedTimetablePdf({ ...savedRun(), teaching_slots: [], break_slots: [] }), /class details/i)
})

test('lays out long real-world names with word wrapping and paginates a wide timetable', async () => {
  const longSubject = 'Advanced Distributed Database Management Systems and Transaction Processing'
  const longFaculty = 'Professor Raghavendra Venkata Subramanian Narayanaswamy'
  const longRoom = 'Information Technology Laboratory and Research Classroom 204'
  const run = savedRun()
  run.teaching_slots = Array.from({ length: 10 }, (_, index) => ({
    day_of_week: 1,
    period_number: index + 1,
    start_time: `${String(index < 5 ? 8 + index : 14 + index - 5).padStart(2, '0')}:00`,
    end_time: `${String(index < 5 ? 9 + index : 15 + index - 5).padStart(2, '0')}:00`,
  }))
  run.break_slots = [{ day_of_week: 1, period_number: 11, start_time: '13:00', end_time: '14:00' }]
  run.entries = Array.from({ length: 6 }, (_, index) => ({
    section_id: sectionId,
    day_of_week: index + 1,
    period_number: 1,
    period_count: 1,
    subject_name: longSubject,
    faculty_name: longFaculty,
    room_name: longRoom,
    activity_type: 'normal',
  }))

  const { doc, prepared } = await createSavedTimetablePdfDocument(run)
  assert.equal(doc.internal.pageSize.getWidth() > doc.internal.pageSize.getHeight(), true)
  assert.ok(doc.getNumberOfPages() > 1, 'wide periods and long rows should paginate instead of shrinking the entire grid')
  const pdfTextOperations = doc.internal.pages.flat().join('\n')
  assert.match(pdfTextOperations, /\(BREAK\) Tj/)
  assert.doesNotMatch(pdfTextOperations, /\(BREA\) Tj|\(K\) Tj/)
  assert.match(pdfTextOperations, /\(2026-2027  \|/)
  const renderedText = [...pdfTextOperations.matchAll(/\(([^)]*)\) Tj/g)].map((match) => match[1]).join(' ')
  for (const word of [...longSubject.split(' '), ...longRoom.split(' ')]) {
    assert.ok(renderedText.includes(word), `expected wrapped word "${word}" to remain intact in the PDF`)
  }
  assert.equal(renderedText.includes('Professor'), false)
  assert.equal(prepared.sections[0].rows.length, 6)
})
