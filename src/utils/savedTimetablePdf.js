import { buildTimetableColumns } from './timetableColumns.js'
import { BRAND_NAME, BRAND_SUBTITLE } from '../branding.js'
import { isCustomSectionActivity, sectionActivityLabel } from './sectionActivity.js'
import { formatTimetableSlotTiming, withSequentialClassLabels } from './timetableDisplayFormatting.js'
import { getTimetableSubjectLabel } from './timetableSubjectLabel.js'

const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const MARGIN = 10
const DAY_COLUMN_WIDTH = 25
const TEACHING_COLUMN_WIDTH = 32
const BREAK_COLUMN_WIDTH = 28
const HEADER_HEIGHT = 13
const TABLE_TOP = 31
const TABLE_BOTTOM = 200
const CELL_PADDING = 2
const MIN_SINGLE_PAGE_COLUMN_SCALE = 0.78

function timeRange(slot) {
  return formatTimetableSlotTiming(slot).replaceAll('–', '-')
}

function entryLabel(entry) {
  if (entry.activity_type && entry.activity_type !== 'normal') return sectionActivityLabel(entry.activity_type, entry.custom_activity_name)
  return getTimetableSubjectLabel(entry)
}

function cellForEntry(entry) {
  const count = Math.max(1, Number(entry.period_count) || 1)
  const last = Number(entry.period_number) + count - 1
  const isActivity = entry.activity_type && entry.activity_type !== 'normal'
  return {
    title: entryLabel(entry),
    faculty: '',
    classroom: isActivity ? '' : entry.room_name || entry.room_code ? `Room: ${entry.room_name || entry.room_code}` : '',
    periodRange: count > 1 ? `Class ${entry.period_number}-Class ${last}` : '',
    activityType: isActivity ? (isCustomSectionActivity(entry) ? 'custom' : entry.activity_type) : 'normal',
  }
}

function sameCustomActivity(left, right) {
  return isCustomSectionActivity(left)
    && isCustomSectionActivity(right)
    && left.custom_activity_id === right.custom_activity_id
    && left.custom_activity_name === right.custom_activity_name
    && left.section_id === right.section_id
    && Number(left.day_of_week) === Number(right.day_of_week)
    && left.activity_type === right.activity_type
}

function slotForColumn(column, dayNumber) {
  if (!column.day_slots) return column
  return column.day_slots.get(dayNumber) ?? column.day_slots.get(0) ?? null
}

function customActivitySpans(dayEntries, columns, dayNumber) {
  const starts = new Map()
  const coveredPeriods = new Set()
  const customEntries = dayEntries
    .filter(isCustomSectionActivity)
    .sort((left, right) => Number(left.period_number) - Number(right.period_number))

  for (const entry of customEntries) {
    const startPeriod = Number(entry.period_number)
    if (coveredPeriods.has(startPeriod)) continue
    const startIndex = columns.findIndex((column) => !column.is_break && Number(column.period_number) === startPeriod)
    if (startIndex < 0) continue
    let spanColumns = 1
    let previousEntry = entry
    let previousSlot = slotForColumn(columns[startIndex], dayNumber)
    let lastSlot = previousSlot
    for (let index = startIndex + 1; index < columns.length; index += 1) {
      const next = columns[index]
      const nextSlot = slotForColumn(next, dayNumber)
      if (next.is_break) {
        if (nextSlot) break
        spanColumns += 1
        continue
      }
      const nextPeriod = Number(next.period_number)
      if (!nextSlot || nextPeriod !== Number(previousEntry.period_number) + 1) break
      const nextEntry = dayEntries.find((candidate) => Number(candidate.period_number) === nextPeriod)
      if (!sameCustomActivity(entry, nextEntry)) break
      if (previousSlot?.end_time && nextSlot.start_time && String(nextSlot.start_time) < String(previousSlot.end_time)) break
      spanColumns += 1
      coveredPeriods.add(nextPeriod)
      previousEntry = nextEntry
      previousSlot = nextSlot
      lastSlot = nextSlot
    }
    if (spanColumns > 1) starts.set(startPeriod, { spanColumns, lastSlot })
  }
  return { starts, coveredPeriods }
}

export function configuredBlocksPerDay(teachingSlots) {
  return new Set((teachingSlots || [])
    .map((slot) => Number(slot.period_number))
    .filter((period) => Number.isInteger(period) && period > 0)).size
}

export function savedRunPdfScheduleContext(run, { branchId = null, branchName = '' } = {}) {
  const teachingSlots = Array.isArray(run?.teaching_slots) ? run.teaching_slots : []
  const breakSlots = Array.isArray(run?.break_slots) ? run.break_slots : []
  const snapshotSlots = [
    ...teachingSlots.map((slot) => ({ ...slot, is_break: false })),
    ...breakSlots.map((slot) => ({ ...slot, is_break: true })),
  ]
  return {
    branch: { id: branchId, name: branchName },
    academicSetupTimeSlots: snapshotSlots,
    academicSetupTeachingSlots: snapshotSlots.filter((slot) => !slot.is_break),
    academicSetupBreakSlots: snapshotSlots.filter((slot) => slot.is_break),
    academicSetupBlocksPerDay: configuredBlocksPerDay(teachingSlots),
  }
}

function columnsForConfiguredBlocks(columns, blocksPerDay) {
  const teachingPeriods = new Set(columns
    .filter((column) => column.is_break !== true && column.isBreak !== true)
    .map((column) => Number(column.period_number)))
  for (let period = 1; period <= blocksPerDay; period += 1) {
    if (!teachingPeriods.has(period)) {
      throw new Error(`Saved timetable class data is incomplete: configured class ${period} is missing.`)
    }
  }
  return columns.filter((column) => column.is_break === true || column.isBreak === true
    || (Number(column.period_number) > 0 && Number(column.period_number) <= blocksPerDay))
}

export function prepareSavedTimetablePdf(run, { collegeName = '', columns: previewColumns = null, blocksPerDay: suppliedBlocksPerDay = null } = {}) {
  if (!run || !Array.isArray(run.entries) || run.entries.length === 0) {
    throw new Error('This saved timetable has no entries to download.')
  }
  if (!Array.isArray(run.sections) || run.sections.length === 0) {
    throw new Error('Section details are unavailable for this saved timetable.')
  }
  const sourceColumns = Array.isArray(previewColumns)
    ? previewColumns
    : buildTimetableColumns(run.teaching_slots || [], run.break_slots || [])
  if (sourceColumns.length === 0) throw new Error('Class details are unavailable for this saved timetable.')
  const blocksPerDay = Number.isInteger(suppliedBlocksPerDay) && suppliedBlocksPerDay > 0
    ? suppliedBlocksPerDay
    : configuredBlocksPerDay(run.teaching_slots)
  if (blocksPerDay === 0) throw new Error('Teaching class details are unavailable for this saved timetable.')
  const columns = withSequentialClassLabels(columnsForConfiguredBlocks(sourceColumns, blocksPerDay))

  const sections = run.sections.map((section) => {
    const entries = run.entries.filter((entry) => entry.section_id === section.section_id)
    if (entries.length === 0) throw new Error(`No timetable entries are available for ${section.section_name || 'a section'}.`)
    const configuredDays = [...(run.teaching_slots || []), ...(run.break_slots || [])]
      .map((slot) => Number(slot.day_of_week) || 0)
    const dayCount = Math.min(DAY_NAMES.length, Math.max(6, ...configuredDays))
    const rows = DAY_NAMES.slice(0, dayCount).map((day, index) => {
      const dayNumber = index + 1
      const dayEntries = entries.filter((entry) => Number(entry.day_of_week) === dayNumber)
      const customSpans = customActivitySpans(dayEntries, columns, dayNumber)
      const cells = columns.map((column, columnIndex) => {
        const daySlot = column.day_slots ? column.day_slots.get(dayNumber) ?? column.day_slots.get(0) : column
        if (column.is_break) return daySlot
          ? { title: 'BREAK', faculty: '', classroom: '', periodRange: '', activityType: 'break', timing: timeRange(daySlot), spanColumns: 1 }
          : null
        const period = Number(column.period_number)
        const entry = dayEntries.find((candidate) => Number(candidate.period_number) === period)
        if (customSpans.coveredPeriods.has(period)) return { continuation: true }
        if (!entry) {
          const continuation = dayEntries.some((candidate) => {
            const start = Number(candidate.period_number)
            const count = Math.max(1, Number(candidate.period_count) || 1)
            return period > start && period < start + count
          })
          return continuation ? { continuation: true } : null
        }
        const customSpan = customSpans.starts.get(period)
        if (customSpan) {
          const timing = daySlot?.start_time && customSpan.lastSlot?.end_time
            ? timeRange({ start_time: daySlot.start_time, end_time: customSpan.lastSlot.end_time })
            : undefined
          return { ...cellForEntry(entry), ...(timing ? { timing } : {}), spanColumns: customSpan.spanColumns }
        }
        const count = Math.max(1, Number(entry.period_count) || 1)
        let spanColumns = 1
        while (spanColumns < count && columnIndex + spanColumns < columns.length) {
          const next = columns[columnIndex + spanColumns]
          if (next.is_break) {
            if (next.day_slots?.has(dayNumber)) break
            spanColumns += 1
            continue
          }
          if (Number(next.period_number) >= period + count) break
          spanColumns += 1
        }
        return { ...cellForEntry(entry), ...(column.day_slots ? { timing: timeRange(daySlot) } : {}), spanColumns }
      })
      return { day, dayNumber, cells }
    })
    return {
      sectionId: section.section_id,
      sectionName: section.section_name || 'Section',
      branchName: section.branch_name || '',
      yearOfStudy: section.year_of_study,
      semester: section.semester_number,
      columns: columns.map((column) => ({
        label: column.display_label,
        timing: timeRange(column),
        isBreak: column.is_break === true,
      })),
      rows,
    }
  })
  return {
    collegeName: String(collegeName || '').trim(),
    academicYear: run.academic_year_name || 'Academic year unavailable',
    version: run.version_number,
    blocksPerDay,
    sections,
  }
}

function safeFilename(value) {
  return String(value || 'saved-timetable').normalize('NFKD').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || 'saved-timetable'
}

function pdfText(value) {
  return String(value ?? '').replace(/[–—]/g, '-')
}

function wrapAtWords(doc, value, maxWidth) {
  const words = String(value || '').trim().split(/\s+/).filter(Boolean)
  if (!words.length) return []
  const lines = []
  let line = ''
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word
    if (line && doc.getTextWidth(candidate) > maxWidth) {
      lines.push(line)
      line = word
    } else {
      line = candidate
    }
  }
  if (line) lines.push(line)
  return lines
}

function fitLines(doc, text, maxWidth, baseSize, bold = false) {
  let fontSize = baseSize
  let lines = []
  for (; fontSize >= 4; fontSize -= 0.25) {
    doc.setFont('helvetica', bold ? 'bold' : 'normal')
    doc.setFontSize(fontSize)
    lines = wrapAtWords(doc, pdfText(text), maxWidth)
    if (lines.every((line) => doc.getTextWidth(line) <= maxWidth + 0.1)) break
  }
  return { lines, fontSize: Math.max(4, fontSize) }
}

function cellLayout(doc, cell, width) {
  if (cell?.continuation) return { height: 16, title: null, details: [] }
  if (!cell) return { height: 16, title: null, details: [] }
  const maxWidth = Math.max(5, width - CELL_PADDING * 2)
  const title = fitLines(doc, cell.title, maxWidth, cell.activityType === 'break' ? 9 : 8.2, true)
  const details = [cell.faculty, cell.classroom, cell.timing].filter(Boolean).map((detail) => fitLines(doc, detail, maxWidth, cell.activityType === 'break' ? 6.5 : 6.5))
  const titleHeight = title.lines.length * 3.55
  const detailsHeight = details.reduce((sum, detail) => sum + detail.lines.length * 2.9 + 0.5, 0)
  const rangeHeight = cell.periodRange ? 3 : 0
  return { height: Math.max(16, CELL_PADDING * 2 + titleHeight + detailsHeight + rangeHeight), title, details }
}

function cellColors(cell, column) {
  if (column.isBreak && cell) return [241, 245, 249]
  if (cell?.activityType === 'library') return [240, 253, 244]
  if (cell?.activityType === 'no_class') return [255, 247, 237]
  if (cell?.activityType === 'seminar' || cell?.activityType === 'custom') return [250, 245, 255]
  return cell ? [239, 246, 255] : [255, 255, 255]
}

function drawCell(doc, { x, y, width, height, cell, column, layout }) {
  doc.setFillColor(...cellColors(cell, column))
  doc.setDrawColor(148, 163, 184)
  doc.setLineWidth(0.25)
  doc.rect(x, y, width, height, 'FD')
  if (!cell || !layout?.title) return

  let textY = column.isBreak
    ? y + height / 2 - (layout.title.lines.length * 3.55 + layout.details.reduce((sum, detail) => sum + detail.lines.length * 2.9 + 0.5, 0)) / 2 + 2.2
    : y + CELL_PADDING + 2.2
  if (column.isBreak) {
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(layout.title.fontSize)
    doc.text(layout.title.lines, x + width / 2, textY, { align: 'center', maxWidth: width - CELL_PADDING * 2 })
    textY += layout.title.lines.length * 3.55 + 0.35
    for (const detail of layout.details) {
      doc.setFont('helvetica', 'normal')
      doc.setFontSize(detail.fontSize)
      doc.text(detail.lines, x + width / 2, textY, { align: 'center', maxWidth: width - CELL_PADDING * 2 })
      textY += detail.lines.length * 2.9 + 0.5
    }
    return
  }
  const alignment = Number(cell.spanColumns) > 1 ? 'center' : 'left'
  const textX = alignment === 'center' ? x + width / 2 : x + CELL_PADDING
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(layout.title.fontSize)
  doc.text(layout.title.lines, textX, textY, { align: alignment, maxWidth: width - CELL_PADDING * 2 })
  textY += layout.title.lines.length * 3.55 + 0.35
  for (const detail of layout.details) {
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(detail.fontSize)
    doc.text(detail.lines, textX, textY, { align: alignment, maxWidth: width - CELL_PADDING * 2 })
    textY += detail.lines.length * 2.9 + 0.5
  }
  if (cell.periodRange) {
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(6.2)
    doc.text(cell.periodRange, textX, textY, { align: alignment, maxWidth: width - CELL_PADDING * 2 })
  }
}

function columnWidth(column) {
  return Number(column.pdf_width_mm) || (column.isBreak ? BREAK_COLUMN_WIDTH : TEACHING_COLUMN_WIDTH)
}

function splitColumnGroups(columns, availableColumnWidth) {
  const naturalWidth = (column) => column.isBreak ? BREAK_COLUMN_WIDTH : TEACHING_COLUMN_WIDTH
  const totalNaturalWidth = columns.reduce((sum, column) => sum + naturalWidth(column), 0)
  const singlePageScale = Math.min(1, availableColumnWidth / Math.max(1, totalNaturalWidth))
  if (singlePageScale >= MIN_SINGLE_PAGE_COLUMN_SCALE) {
    return [{
      indexes: columns.map((_, index) => index),
      columns: columns.map((column) => ({ ...column, pdf_width_mm: naturalWidth(column) * singlePageScale })),
    }]
  }

  const groups = []
  let currentIndexes = []
  let currentWidth = 0
  columns.forEach((column, index) => {
    const width = naturalWidth(column)
    if (currentIndexes.length && currentWidth + width > availableColumnWidth) {
      groups.push(currentIndexes)
      currentIndexes = []
      currentWidth = 0
    }
    currentIndexes.push(index)
    currentWidth += width
  })
  if (currentIndexes.length) groups.push(currentIndexes)

  // Balance a tiny trailing group (often just P7/P8) with the preceding page.
  const groupWidth = (indexes) => indexes.reduce((sum, index) => sum + naturalWidth(columns[index]), 0)
  while (groups.length > 1 && groupWidth(groups.at(-1)) < availableColumnWidth * 0.45 && groups.at(-2).length > 1) {
    const previous = groups.at(-2)
    const movedIndex = previous.at(-1)
    const movedWidth = naturalWidth(columns[movedIndex])
    if (groupWidth(groups.at(-1)) + movedWidth > availableColumnWidth) break
    previous.pop()
    groups.at(-1).unshift(movedIndex)
  }

  return groups.map((indexes) => {
    const width = groupWidth(indexes)
    const scale = Math.min(1, availableColumnWidth / Math.max(1, width))
    return {
      indexes,
      columns: indexes.map((index) => ({ ...columns[index], pdf_width_mm: naturalWidth(columns[index]) * scale })),
    }
  })
}

function layoutsForRow(doc, row, columns) {
  const layouts = row.cells.map((cell, index) => {
    const span = Math.max(1, Number(cell?.spanColumns) || 1)
    const width = columns.slice(index, index + span).reduce((sum, column) => sum + columnWidth(column), 0)
    return cellLayout(doc, cell, width)
  })
  return { row, layouts, height: Math.max(16, ...layouts.map((layout) => layout.height)) }
}

function splitRowsForPage(rowLayouts, maxHeight) {
  const pages = []
  let rows = []
  let height = 0
  for (const row of rowLayouts) {
    if (rows.length && height + row.height > maxHeight) {
      pages.push(rows)
      rows = []
      height = 0
    }
    rows.push(row)
    height += row.height
  }
  if (rows.length) pages.push(rows)
  return pages
}

function addPageHeading(doc, prepared, section, pageWidth) {
  let headingY = 12
  if (prepared.collegeName) {
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(14)
    doc.text(pdfText(prepared.collegeName), pageWidth / 2, 8, { align: 'center', maxWidth: pageWidth - MARGIN * 2 })
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(7)
    doc.text(BRAND_SUBTITLE, pageWidth / 2, 12.5, { align: 'center', maxWidth: pageWidth - MARGIN * 2 })
    headingY = 18
  }
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(12)
  const title = prepared.version == null ? 'Weekly Timetable' : `${prepared.academicYear} - Version ${prepared.version}`
  doc.text(pdfText(title), pageWidth / 2, headingY, { align: 'center' })
  headingY += 5
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8.5)
  const sectionLabel = [section.sectionName, section.branchName].filter(Boolean).join(' - ')
  const detail = `${prepared.academicYear}  |  ${sectionLabel}  |  Year ${section.yearOfStudy ?? '—'}  |  Semester ${section.semester ?? '—'}`
  doc.text(pdfText(detail), pageWidth / 2, headingY, { align: 'center', maxWidth: pageWidth - MARGIN * 2 })
}

function drawTablePage(doc, prepared, section, pageColumns, pageRows, pageWidth) {
  addPageHeading(doc, prepared, section, pageWidth)
  const dayWidth = DAY_COLUMN_WIDTH
  let x = MARGIN
  const headerY = TABLE_TOP
  doc.setFillColor(226, 232, 240)
  doc.setDrawColor(100, 116, 139)
  doc.rect(x, headerY, dayWidth, HEADER_HEIGHT, 'FD')
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(7.5)
  doc.text('DAY', x + CELL_PADDING, headerY + 8)
  x += dayWidth

  pageColumns.forEach((column) => {
    const width = columnWidth(column)
    doc.setFillColor(...(column.isBreak ? [226, 232, 240] : [241, 245, 249]))
    doc.setDrawColor(100, 116, 139)
    doc.rect(x, headerY, width, HEADER_HEIGHT, 'FD')
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(column.isBreak ? 8 : 7.5)
    doc.text(column.label, x + CELL_PADDING, headerY + 5)
    if (column.timing) {
      const timing = fitLines(doc, column.timing, width - 2, 6.25)
      doc.setFont('helvetica', 'normal')
      doc.setFontSize(timing.fontSize)
      doc.text(timing.lines, x + CELL_PADDING, headerY + 9, { maxWidth: width - 2 })
    }
    x += width
  })

  let y = headerY + HEADER_HEIGHT
  for (const rowLayout of pageRows) {
    const { row, layouts, height } = rowLayout
    doc.setFillColor(248, 250, 252)
    doc.setDrawColor(148, 163, 184)
    doc.rect(MARGIN, y, dayWidth, height, 'FD')
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(7.5)
    doc.text(row.day, MARGIN + CELL_PADDING, y + height / 2 + 1, { maxWidth: dayWidth - CELL_PADDING * 2 })
    let cellX = MARGIN + dayWidth
    for (let columnIndex = 0; columnIndex < pageColumns.length;) {
      const column = pageColumns[columnIndex]
      const cell = row.cells[columnIndex]
      if (column.isBreak) {
        drawCell(doc, { x: cellX, y, width: columnWidth(column), height, cell, column, layout: layouts[columnIndex] })
        cellX += columnWidth(column)
        columnIndex += 1
        continue
      }
      if (cell?.continuation) {
        columnIndex += 1
        cellX += columnWidth(column)
        continue
      }
      const span = Math.max(1, Number(cell?.spanColumns) || 1)
      const spanColumns = pageColumns.slice(columnIndex, columnIndex + span)
      const width = spanColumns.reduce((sum, item) => sum + columnWidth(item), 0)
      drawCell(doc, { x: cellX, y, width, height, cell, column, layout: layouts[columnIndex] })
      cellX += width
      columnIndex += spanColumns.length
    }
    y += height
  }
}

export async function createSavedTimetablePdfDocument(run, options = {}) {
  const prepared = prepareSavedTimetablePdf(run, options)
  const { jsPDF } = await import('jspdf')
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4', compress: true })
  const pageWidth = doc.internal.pageSize.getWidth()
  const usableWidth = pageWidth - MARGIN * 2
  const availableColumnWidth = usableWidth - DAY_COLUMN_WIDTH
  const maxBodyHeight = TABLE_BOTTOM - TABLE_TOP - HEADER_HEIGHT
  let pageStarted = false
  const pageLayouts = []

  for (const section of prepared.sections) {
    const columnGroups = splitColumnGroups(section.columns, availableColumnWidth)
    for (const columnGroup of columnGroups) {
      const { columns: pageColumns, indexes } = columnGroup
      const groupRows = section.rows.map((row) => ({
        ...row,
        cells: indexes.map((index) => row.cells[index]),
      }))
      const rowLayouts = groupRows.map((row) => layoutsForRow(doc, row, pageColumns))
      const rowPages = splitRowsForPage(rowLayouts, maxBodyHeight)
      for (const pageRows of rowPages) {
        if (pageStarted) doc.addPage('a4', 'landscape')
        drawTablePage(doc, prepared, section, pageColumns, pageRows, pageWidth)
        const tableWidth = DAY_COLUMN_WIDTH + pageColumns.reduce((sum, column) => sum + columnWidth(column), 0)
        let columnLeft = MARGIN + DAY_COLUMN_WIDTH
        const columnLayouts = pageColumns.map((column) => {
          const width = columnWidth(column)
          const layout = { label: column.label, left: columnLeft, width, right: columnLeft + width }
          columnLeft += width
          return layout
        })
        pageLayouts.push({
          pageNumber: pageLayouts.length + 1,
          sectionId: section.sectionId,
          columnLabels: pageColumns.map((column) => column.label),
          columns: columnLayouts,
          dayColumn: { left: MARGIN, width: DAY_COLUMN_WIDTH, right: MARGIN + DAY_COLUMN_WIDTH },
          tableLeft: MARGIN,
          tableRight: MARGIN + tableWidth,
          pageWidth,
        })
        pageStarted = true
      }
    }
  }
  return { doc, prepared, pageLayouts }
}

export async function downloadSavedTimetablePdf(run, {
  collegeName = import.meta.env?.VITE_COLLEGE_NAME || BRAND_NAME,
  isCurrent = () => true,
  columns = null,
  blocksPerDay = null,
  diagnosticContext = {},
  onDiagnostics = null,
} = {}) {
  const { doc, prepared, pageLayouts } = await createSavedTimetablePdfDocument(run, { collegeName, columns, blocksPerDay })
  if (!isCurrent()) throw new Error('The selected branch changed while the PDF was being prepared. Reopen its timetable and try again.')
  const firstSectionColumns = prepared.sections[0]?.columns || []
  const pdfPages = doc.internal.pages.slice(1)
  const p7TextPages = pdfPages.flatMap((page, index) => page.join('\n').includes('(Class 7) Tj') ? [index + 1] : [])
  const diagnosticReport = {
    captured_at: new Date().toISOString(),
    branch: diagnosticContext.branch || null,
    saved_timetable_run_id: run?.id || null,
    academic_setup_time_slots: diagnosticContext.academicSetupTimeSlots || [],
    academic_setup_teaching_slots: diagnosticContext.academicSetupTeachingSlots || [],
    academic_setup_break_slots: diagnosticContext.academicSetupBreakSlots || [],
    academic_setup_teaching_period_count: diagnosticContext.academicSetupBlocksPerDay ?? null,
    saved_run_snapshot: {
      teaching_slots: run?.teaching_slots || [],
      break_slots: run?.break_slots || [],
    },
    preview_period_headers: (columns || []).map((column) => column.is_break === true ? 'BREAK' : `Class ${column.period_number}`),
    pdf_generator_input_period_headers: (columns || []).map((column) => column.is_break === true ? 'BREAK' : `Class ${column.period_number}`),
    configured_teaching_period_count: prepared.blocksPerDay,
    period_headers_after_pdf_filtering: firstSectionColumns.map((column) => column.label),
    pdf_table_column_count: firstSectionColumns.length,
    pdf_table_teaching_period_column_count: firstSectionColumns.filter((column) => column.label.startsWith('Class ')).length,
    pdf_page_count: doc.getNumberOfPages(),
    pages: pageLayouts,
    p7_included_in_final_pdf_layout: pageLayouts.some((page) => page.columnLabels.includes('Class 7')),
    p7_header_text_in_pdf_document: p7TextPages.length > 0,
    p7_header_pages: p7TextPages,
  }
  if (onDiagnostics) await onDiagnostics(diagnosticReport)
  if (!isCurrent()) throw new Error('The selected branch changed while the PDF was being prepared. Reopen its timetable and try again.')
  doc.save(`${safeFilename(prepared.sections[0]?.sectionName)}-${safeFilename(prepared.academicYear)}.pdf`)
  return { ...prepared, diagnostics: diagnosticReport }
}
