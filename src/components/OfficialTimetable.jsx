import { generateSubjectAbbreviation } from '../utils/subjectAbbreviation.js'
import { TimetableDayRow } from './TimetableDayRow.js'
import { getTimetableSubjectLabel } from '../utils/timetableSubjectLabel.js'
import { formatTimetableSlotTiming, withSequentialClassLabels } from '../utils/timetableDisplayFormatting.js'

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

function uniqueSubjects(entries) {
  const items = new Map()
  for (const entry of entries) {
    if (entry.activity_type && entry.activity_type !== 'normal') continue
    const key = entry.subject_id || `${entry.subject_code || ''}:${entry.subject_name || ''}`
    if (!items.has(key)) items.set(key, { ...entry, assignedFaculty: new Map(), assistantFaculty: new Map() })
    const facultyKey = entry.faculty_id ? String(entry.faculty_id) : entry.faculty_name ? `name:${entry.faculty_name}` : null
    if (facultyKey) items.get(key).assignedFaculty.set(facultyKey, { id: entry.faculty_id ? String(entry.faculty_id) : null, name: entry.faculty_name || '', role: 'primary' })
    for (const assistant of entry.assistant_faculty ?? []) {
      const assistantKey = String(assistant.faculty_id || assistant.faculty_name || '')
      if (assistantKey) {
        const assigned = { id: assistant.faculty_id ? String(assistant.faculty_id) : null, name: assistant.faculty_name || '', role: 'assistant' }
        items.get(key).assignedFaculty.set(assistantKey, assigned)
        items.get(key).assistantFaculty.set(assistantKey, assigned)
      }
    }
  }
  return [...items.values()]
}

function buildVerticalBreakMerges(periods) {
  const merges = new Map()
  for (const period of periods) {
    if (!period.is_break) continue
    const availableDays = DAYS.map((_, index) => {
      const day = index + 1
      return Boolean(period.day_slots ? period.day_slots.get(day) || period.day_slots.get(0) : period.start_time || period.end_time)
    })
    const starts = new Map()
    const coveredDays = new Set()
    for (let index = 0; index < availableDays.length;) {
      if (!availableDays[index]) { index += 1; continue }
      let end = index + 1
      while (availableDays[end]) end += 1
      const span = end - index
      if (span > 1) {
        starts.set(index + 1, span)
        for (let day = index + 1; day <= end; day += 1) coveredDays.add(day)
      }
      index = end
    }
    if (coveredDays.size) merges.set(period.slot_order, { starts, coveredDays })
  }
  return merges
}

export function OfficialTimetable({ section, entries, periods, academicYear, crcName = null, subjectDetails = new Map(), facultyDetails = new Map(), title = 'TIME TABLE' }) {
  const subjects = uniqueSubjects(entries)
  const branchName = section.branch_name || section.branch || ''
  const branchCode = String(branchName).trim().toUpperCase()
  const departmentName = import.meta.env.VITE_DEPARTMENT_NAME
    || (['CSE', 'COMPUTER SCIENCE AND ENGINEERING'].includes(branchCode)
      ? 'DEPARTMENT OF COMPUTER SCIENCE AND ENGINEERING'
      : ['MECH', 'MECHANICAL'].includes(branchCode)
        ? 'DEPARTMENT OF MECHANICAL ENGINEERING'
        : `DEPARTMENT OF ${branchName || '—'}`)
  const room = section.classroom_name || section.room_name || section.classroom || entries.find((entry) => entry.room_name || entry.room_code)?.room_name || entries.find((entry) => entry.room_code)?.room_code || '—'
  const sectionDetails = [section.section_name, section.year_of_study && `Year ${section.year_of_study}`, section.semester_number && `Semester ${section.semester_number}`].filter(Boolean).join(' · ')
  const breakMerges = buildVerticalBreakMerges(periods)
  const headerColumns = withSequentialClassLabels(periods)
  return <article className="official-timetable">
    <header className="official-masthead">
      <img src="/timetable-logo.webp" alt="College emblem" />
      <div className="official-institution">
        <h1>{import.meta.env.VITE_UNIVERSITY_NAME || 'JAWAHARLAL NEHRU TECHNOLOGICAL UNIVERSITY, ANANTAPUR'}</h1>
        <h2>{import.meta.env.VITE_COLLEGE_NAME || 'COLLEGE OF ENGINEERING (AUTONOMOUS), ANANTAPUR'}</h2>
        <h2>{departmentName}</h2>
      </div>
    </header>
    <div className="official-title-row">
      <div className="official-meta"><strong>{sectionDetails || branchName}</strong><span>Academic Year: {academicYear || '—'}</span><span>Class: {room}</span></div>
      <div className="official-title"><strong>{title}</strong>{section.commemorates && <span>{section.commemorates}</span>}</div>
      <div className="official-meta official-meta-right"><strong>Branch: {branchName || '—'}</strong><span>CRC: {crcName || 'Not assigned'}</span><span>{section.classroom_code || section.room_code || ''}</span></div>
    </div>
    <table className="official-schedule"><thead><tr><th>DAY /<br />PERIOD</th>{headerColumns.map((slot, index) => <th key={`${slot.slot_order ?? slot.period_number}-${index}`} className={slot.is_break ? 'official-break-heading' : ''}><span className="official-period-label">{slot.display_label}</span><small>{formatTimetableSlotTiming(slot)}</small></th>)}</tr></thead>
      <tbody>{DAYS.map((day, index) => <TimetableDayRow key={day} day={day.slice(0, 3).toUpperCase()} dayNumber={index + 1} sectionId={section.section_id || section.id} entries={entries} periods={periods} breakMerges={breakMerges} renderEntryContent={(entry) => <>
        <strong key="subject-name">{getTimetableSubjectLabel(entry, subjectDetails)}</strong>
        {(entry.room_name || entry.room_code) && <span className="official-room">Room: {entry.room_name || entry.room_code}</span>}
      </>} />)}</tbody>
    </table>
    <table className="official-subjects"><thead><tr><th>S.NO</th><th>CODE</th><th>SUBJECTS</th><th>ABBR</th><th>FACULTY NAME</th><th>FACULTY EMAIL</th><th>FACULTY PHONE</th></tr></thead><tbody>
      {subjects.map((subject, index) => {
        const detail = subjectDetails.get(String(subject.subject_id)) || {}
        const assigned = [...subject.assignedFaculty.values()].map((faculty) => ({ ...faculty, ...(faculty.id ? facultyDetails.get(faculty.id) : {}) }))
        const contactValues = (field) => assigned.length ? assigned.map((faculty) => faculty[field] || (field === 'full_name' ? faculty.name : '') || '—') : ['—']
        const primary = assigned.find((faculty) => faculty.role === 'primary')
        const assistants = [...subject.assistantFaculty.values()]
        return <tr key={subject.subject_id || `${subject.subject_code}-${index}`}>
          <td>{index + 1}.</td><td>{subject.subject_code || '—'}</td><td>{subject.subject_name || '—'}</td>
          <td>{detail.abbreviation || subject.abbreviation || generateSubjectAbbreviation(subject.subject_name, detail.subject_type || subject.subject_type) || '—'}</td>
          <td><span className="official-contact-stack">{subject.subject_type === 'lab'
            ? <><span>Primary: {primary?.full_name || primary?.name || '—'}</span><span>Assistants: {assistants.map((faculty) => faculty.full_name || faculty.name).filter(Boolean).join(', ') || '—'}</span></>
            : contactValues('full_name').map((value, facultyIndex) => <span key={assigned[facultyIndex]?.id || facultyIndex}>{value}</span>)}</span></td>
          <td><span className="official-contact-stack">{contactValues('email').map((value, facultyIndex) => <span key={assigned[facultyIndex]?.id || facultyIndex}>{value}</span>)}</span></td>
          <td><span className="official-contact-stack">{contactValues('phone').map((value, facultyIndex) => <span key={assigned[facultyIndex]?.id || facultyIndex}>{value}</span>)}</span></td>
        </tr>
      })}
    </tbody></table>
    <footer className="official-signatures">{['HOD', 'PIE', 'VICE-PRINCIPAL', 'PRINCIPAL'].map((label) => <div key={label}><span aria-hidden="true" /><strong>{label}</strong></div>)}</footer>
  </article>
}
