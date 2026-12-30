import { getTimetableSubjectLabel } from '../utils/timetableSubjectLabel.js'

const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

function subjectTitle(subject) {
  return getTimetableSubjectLabel(subject)
}

function canFitDuration(slots, day, start, duration) {
  const periods = new Set(slots.filter((slot) => slot.day_of_week === day).map((slot) => slot.period_number))
  return Array.from({ length: duration }, (_, offset) => start + offset).every((period) => periods.has(period))
}

export function TimetableEntryEditor({ entry, editOptions, onSubjectChange, onFacultyChange, onClassroomChange, onPlacementChange }) {
  const labAssignmentFor = (subject) => editOptions.lab_faculty_assignments?.find((assignment) => assignment.section_id === entry.section_id && assignment.subject_id === subject.id)
  const subjects = editOptions.subjects.filter((subject) => subject.section_id === entry.section_id
    && (subject.subject_type !== 'lab' || Boolean(labAssignmentFor(subject))))
  const facultyIds = new Set(editOptions.faculty_subjects
    .filter((mapping) => mapping.subject_id === entry.subject_id)
    .map((mapping) => mapping.faculty_id))
  const faculty = editOptions.faculty.filter((item) => facultyIds.has(item.id))
  const section = editOptions.sections.find((item) => item.id === entry.section_id)
  const expectedRoomType = entry.subject_type === 'lab' ? 'lab' : 'classroom'
  const classrooms = editOptions.classrooms.filter((room) => (
    room.room_type === expectedRoomType && room.capacity >= (section?.student_count ?? 0)
  ))
  const days = [...new Set(editOptions.teaching_slots.map((slot) => slot.day_of_week))].sort((a, b) => a - b)
  const startPeriods = [...new Set(editOptions.teaching_slots
    .filter((slot) => slot.day_of_week === entry.day_of_week)
    .map((slot) => slot.period_number)
    .filter((period) => canFitDuration(editOptions.teaching_slots, entry.day_of_week, period, entry.period_count)))].sort((a, b) => a - b)

  return <div className="timetable-entry-editor" onClick={(event) => event.stopPropagation()}>
    {entry.subject_type === 'lab' && <div className="lab-faculty-current"><strong>Laboratory faculty</strong><span>Primary: {entry.faculty_name || '—'}</span><span>Assistants: {(entry.assistant_faculty || []).map((item) => item.faculty_name).filter(Boolean).join(', ') || '—'}</span></div>}
    <label>Subject
      <select value={entry.subject_id ?? ''} onChange={(event) => onSubjectChange(subjects.find((subject) => subject.id === event.target.value) ?? null)}>
        <option value="">Choose subject</option>
        {subjects.map((subject) => <option key={subject.id} value={subject.id}>{subjectTitle(subject)}</option>)}
      </select>
    </label>
    <label>Faculty
      <select value={entry.faculty_id ?? ''} onChange={(event) => onFacultyChange(event.target.value || null)} disabled={entry.subject_type === 'lab'}>
        <option value="">Choose faculty</option>
        {faculty.map((item) => <option key={item.id} value={item.id}>{item.full_name}</option>)}
      </select>
    </label>
    <label>Classroom
      <select value={entry.classroom_id ?? ''} onChange={(event) => onClassroomChange(event.target.value || null)}>
        <option value="">Choose classroom</option>
        {classrooms.map((room) => <option key={room.id} value={room.id}>{room.room_code || room.room_name}</option>)}
      </select>
    </label>
    <div className="timetable-entry-editor-placement">
      <label>Day
        <select value={entry.day_of_week} onChange={(event) => onPlacementChange(Number(event.target.value), entry.period_number)}>
          {days.map((day) => <option key={day} value={day}>{DAY_NAMES[day - 1] ?? `Day ${day}`}</option>)}
        </select>
      </label>
      <label>Starting class
        <select value={entry.period_number} onChange={(event) => onPlacementChange(entry.day_of_week, Number(event.target.value))}>
          {startPeriods.map((period) => <option key={period} value={period}>Class {period}</option>)}
          {!startPeriods.includes(entry.period_number) && <option value={entry.period_number}>Class {entry.period_number} (invalid)</option>}
        </select>
      </label>
    </div>
    <small>{`${entry.period_count} class${entry.period_count === 1 ? '' : 'es'}; duration is preserved`}</small>
  </div>
}
