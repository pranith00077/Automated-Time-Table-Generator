import { buildTimetableColumns } from './timetableColumns.js'
import { BRAND_SUBTITLE } from '../branding.js'
import { getTimetableSubjectLabel } from './timetableSubjectLabel.js'
import { formatTimetableSlotTiming, formatTimetableTimeRange, withSequentialClassLabels } from './timetableDisplayFormatting.js'

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const MARGIN = 5
const DAY_WIDTH = 22
const CELL_PADDING = 1.05
const TITLE_FONT = 17
const PERSON_FONT = 11.5
const PERIOD_FONT = 9.5
const BREAK_FONT = 9.5

export function prepareFacultyTimetablePdf(data, { collegeName = '' } = {}) {
  if (!data?.academic_year || !data?.faculty) throw new Error('Select an academic year and faculty member first.')
  const columns = withSequentialClassLabels(buildTimetableColumns((data.periods || []).filter((slot) => !slot.is_break), (data.periods || []).filter((slot) => slot.is_break)))
  if (!columns.length) throw new Error('Class details are unavailable for this saved timetable.')
  const conflictIds = new Set((data.conflicts || []).flatMap((conflict) => [conflict.first_entry_id, conflict.second_entry_id]))
  const entries = (data.entries || []).map((entry) => ({ ...entry, hasConflict: conflictIds.has(entry.id) }))
  const entryByCell = new Map()
  for (const entry of entries) {
    for (let offset = 0; offset < Math.max(1, Number(entry.period_count) || 1); offset += 1) {
      entryByCell.set(`${entry.day_of_week}:${Number(entry.period_number) + offset}`, entry)
    }
  }
  return {
    collegeName: String(collegeName || '').trim(),
    academicYear: data.academic_year.name || 'Academic year unavailable',
    yearOfStudy: data.year_of_study ?? null,
    semesterNumber: data.semester_number ?? null,
    facultyName: data.faculty.full_name || 'Faculty',
    columns: columns.map((column) => ({ ...column, label: column.display_label, timing: formatTimetableSlotTiming(column) })),
    rows: DAYS.slice(0, Math.max(6, ...columns.map((column) => Number(column.day_of_week) || 0))).map((day, index) => ({
      day, dayNumber: index + 1,
      cells: columns.map((column) => {
        const daySlot = column.day_slots ? column.day_slots.get(index + 1) ?? column.day_slots.get(0) : column
        if (column.is_break) return daySlot ? { kind: 'break', timing: formatTimetableTimeRange(daySlot, '-') } : { kind: 'free' }
        const entry = entryByCell.get(`${index + 1}:${column.period_number}`)
        return entry ? { ...entry, start_time: daySlot?.start_time, end_time: daySlot?.end_time, kind: 'class' }
          : { kind: 'free', start_time: daySlot?.start_time, end_time: daySlot?.end_time }
      }),
    })),
  }
}

function wrap(doc, value, fontSize, width, bold = false) {
  const text = String(value ?? '').trim()
  if (!text) return []
  doc.setFont('helvetica', bold ? 'bold' : 'normal')
  doc.setFontSize(fontSize)
  return doc.splitTextToSize(text, Math.max(5, width))
}

function cellLines(doc, cell, width, subjectFont) {
  if (cell.kind !== 'class') return []
  const detailFont = Math.max(0.5, subjectFont - 0.25)
  const contentWidth = width - CELL_PADDING * 2
  const subject = wrap(doc, getTimetableSubjectLabel(cell), subjectFont, contentWidth, true)
  const details = [
    [cell.branch_name, cell.section_name].filter(Boolean).join(' / '),
    cell.classroom ? `Room ${cell.classroom}` : '',
    formatTimetableTimeRange(cell, '-'),
    cell.faculty_role ? `Your role: ${cell.faculty_role}` : '',
    Number(cell.period_count) > 1 ? `${cell.period_count} classes` : '',
    cell.hasConflict ? 'SCHEDULING CONFLICT' : '',
  ].filter(Boolean).flatMap((value) => wrap(doc, value, detailFont, contentWidth, value === 'SCHEDULING CONFLICT'))
  return [
    ...subject.map((text) => ({ text, size: subjectFont, bold: true })),
    ...details.map((text) => ({ text, size: detailFont, bold: text === 'SCHEDULING CONFLICT' })),
  ]
}

function columnWidths(columns, pageWidth) {
  const available = pageWidth - MARGIN * 2 - DAY_WIDTH
  const units = columns.reduce((sum, column) => sum + (column.is_break ? 0.82 : 1), 0)
  const unit = available / Math.max(1, units)
  return columns.map((column) => ({ ...column, width: unit * (column.is_break ? 0.82 : 1) }))
}

function rowLayouts(doc, rows, columns, subjectFont) {
  const detailFont = Math.max(0.5, subjectFont - 0.25)
  const lineHeight = Math.max(0.65, detailFont * 0.43)
  return rows.map((row) => {
    const lines = row.cells.map((cell, index) => cellLines(doc, cell, columns[index].width, subjectFont))
    const count = Math.max(1, ...lines.map((items) => items.length))
    const hasBreak = row.cells.some((cell) => cell.kind === 'break')
    const hasFree = row.cells.some((cell) => cell.kind === 'free')
    const minimum = hasBreak || hasFree ? 10 : 9
    return { row, lines, height: Math.max(minimum, CELL_PADDING * 2 + count * lineHeight + 1.2), lineHeight }
  })
}

function fitLayout(doc, prepared, columns, pageHeight, tableTop, headerHeight) {
  const bodyHeight = pageHeight - MARGIN - tableTop - headerHeight
  for (let subjectFont = 8.5; subjectFont >= 0.5; subjectFont -= 0.25) {
    const rows = rowLayouts(doc, prepared.rows, columns, subjectFont)
    const totalHeight = rows.reduce((sum, row) => sum + row.height, 0)
    if (totalHeight <= bodyHeight) return { rows, subjectFont, totalHeight, bodyHeight }
  }
  const subjectFont = 0.5
  const rows = rowLayouts(doc, prepared.rows, columns, subjectFont)
  return { rows, subjectFont, totalHeight: rows.reduce((sum, row) => sum + row.height, 0), bodyHeight }
}

function drawBox(doc, x, y, width, height, fill, stroke = [148, 163, 184], lineWidth = 0.22) {
  doc.setFillColor(...fill); doc.setDrawColor(...stroke); doc.setLineWidth(lineWidth)
  doc.rect(x, y, width, height, 'FD')
}

function drawHeading(doc, prepared, pageWidth) {
  const fitHeading = (text, requestedSize) => {
    let size = requestedSize
    doc.setFont('helvetica', 'normal')
    while (size > 6) {
      doc.setFontSize(size)
      if (doc.getTextWidth(text) <= pageWidth - MARGIN * 2) break
      size -= 0.25
    }
    return size
  }
  if (prepared.collegeName) {
    doc.setFontSize(fitHeading(prepared.collegeName, 9.5))
    doc.text(prepared.collegeName, MARGIN, 7)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(6.5)
    doc.text(BRAND_SUBTITLE, MARGIN, 10.5, { maxWidth: pageWidth - MARGIN * 2 })
  }
  doc.setFont('helvetica', 'bold'); doc.setFontSize(TITLE_FONT)
  doc.text('Faculty Weekly Timetable', pageWidth / 2, 15, { align: 'center', maxWidth: pageWidth - MARGIN * 2 })
  const facultyFont = fitHeading(prepared.facultyName, PERSON_FONT)
  doc.setFont('helvetica', 'bold'); doc.setFontSize(facultyFont)
  doc.text(prepared.facultyName, pageWidth / 2, 21, { align: 'center', maxWidth: pageWidth - MARGIN * 2 })
  const yearLabel = prepared.yearOfStudy ? ` · ${['', '1st', '2nd', '3rd', '4th'][Number(prepared.yearOfStudy)]} Year` : ''
  const academicPeriod = `Academic session: ${prepared.academicYear}${yearLabel}${prepared.semesterNumber ? ` · Semester ${prepared.semesterNumber}` : ''}`
  doc.setFont('helvetica', 'normal'); doc.setFontSize(fitHeading(academicPeriod, 9))
  doc.text(academicPeriod, pageWidth / 2, 26, { align: 'center', maxWidth: pageWidth - MARGIN * 2 })
}

function drawPage(doc, prepared, columns, layout, pageWidth, pageHeight) {
  const tableTop = 29
  const headerHeight = 12
  drawHeading(doc, prepared, pageWidth)
  drawBox(doc, MARGIN, tableTop, DAY_WIDTH, headerHeight, [226, 232, 240])
  doc.setFont('helvetica', 'bold'); doc.setFontSize(PERIOD_FONT)
  doc.text('DAY', MARGIN + DAY_WIDTH / 2, tableTop + 8, { align: 'center' })

  let x = MARGIN + DAY_WIDTH
  columns.forEach((column) => {
    drawBox(doc, x, tableTop, column.width, headerHeight, column.is_break ? [226, 232, 240] : [241, 245, 249])
    doc.setFont('helvetica', 'bold'); doc.setFontSize(column.is_break ? BREAK_FONT : PERIOD_FONT)
    doc.text(column.is_break ? 'BREAK' : `Class ${column.period_number}`, x + column.width / 2, tableTop + 5.3, { align: 'center', maxWidth: column.width - 1.5 })
    if (column.timing) {
      doc.setFont('helvetica', 'normal'); doc.setFontSize(6.7)
      doc.text(column.timing, x + column.width / 2, tableTop + 10, { align: 'center', maxWidth: column.width - 1.5 })
    }
    x += column.width
  })

  const extraHeight = Math.max(0, layout.bodyHeight - layout.totalHeight) / Math.max(1, layout.rows.length)
  let y = tableTop + headerHeight
  layout.rows.forEach(({ row, lines, height: naturalHeight, lineHeight }) => {
    const height = naturalHeight + extraHeight
    drawBox(doc, MARGIN, y, DAY_WIDTH, height, [248, 250, 252])
    doc.setFont('helvetica', 'bold'); doc.setFontSize(8)
    doc.text(row.day.slice(0, 3), MARGIN + DAY_WIDTH / 2, y + height / 2 + 1, { align: 'center' })
    let cellX = MARGIN + DAY_WIDTH
    row.cells.forEach((cell, index) => {
      const column = columns[index]
      const conflict = cell.kind === 'class' && cell.hasConflict
      const fill = cell.kind === 'break' ? [241, 245, 249] : cell.kind === 'free' ? [255, 255, 255] : conflict ? [254, 226, 226] : [239, 246, 255]
      drawBox(doc, cellX, y, column.width, height, fill, conflict ? [220, 38, 38] : [148, 163, 184], conflict ? 0.65 : 0.22)
      if (cell.kind === 'break') {
        doc.setFont('helvetica', 'bold'); doc.setFontSize(BREAK_FONT)
        doc.text('BREAK', cellX + column.width / 2, y + height / 2, { align: 'center', maxWidth: column.width - 2 })
        doc.setFont('helvetica', 'normal'); doc.setFontSize(6.5)
        doc.text(cell.timing, cellX + column.width / 2, y + height / 2 + 3, { align: 'center', maxWidth: column.width - 2 })
      } else if (cell.kind === 'free') {
        doc.setFont('helvetica', 'italic'); doc.setFontSize(7.5)
        doc.text('Free', cellX + column.width / 2, y + height / 2 + 1, { align: 'center', maxWidth: column.width - 2 })
      } else {
        const content = lines[index]
        const blockHeight = content.length * lineHeight
        let textY = y + Math.max(CELL_PADDING + 2, (height - blockHeight) / 2 + lineHeight * 0.78)
        content.forEach((line) => {
          doc.setFont('helvetica', line.bold ? 'bold' : 'normal'); doc.setFontSize(line.size)
          doc.text(line.text, cellX + CELL_PADDING, textY, { maxWidth: column.width - CELL_PADDING * 2 })
          textY += lineHeight
        })
      }
      cellX += column.width
    })
    y += height
  })
  doc.setTextColor(0, 0, 0)
}

export async function createFacultyTimetablePdfDocument(data, options = {}) {
  const prepared = prepareFacultyTimetablePdf(data, options)
  const { jsPDF } = await import('jspdf')
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4', compress: true })
  const pageWidth = doc.internal.pageSize.getWidth()
  const pageHeight = doc.internal.pageSize.getHeight()
  const columns = columnWidths(prepared.columns, pageWidth)
  const tableTop = 29
  const headerHeight = 12
  const layout = fitLayout(doc, prepared, columns, pageHeight, tableTop, headerHeight)
  drawPage(doc, prepared, columns, layout, pageWidth, pageHeight)
  return { doc, prepared, pageCount: 1, subjectFontSize: layout.subjectFont, detailFontSize: Math.max(0.5, layout.subjectFont - 0.25), bodyHeight: layout.bodyHeight, contentHeight: layout.totalHeight }
}

export async function downloadFacultyTimetablePdf(data, options = {}) {
  const { doc, prepared } = await createFacultyTimetablePdfDocument(data, options)
  const filename = `${prepared.facultyName}-${prepared.academicYear}${prepared.yearOfStudy ? `-${prepared.yearOfStudy}Year` : ''}${prepared.semesterNumber ? `-Semester-${prepared.semesterNumber}` : ''}`.normalize('NFKD').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || 'faculty-timetable'
  doc.save(`${filename}.pdf`)
  return prepared
}
