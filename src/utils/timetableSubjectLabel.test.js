import assert from 'node:assert/strict'
import test from 'node:test'
import { getTimetableSubjectLabel } from './timetableSubjectLabel.js'

test('uses the selected subject abbreviation and falls back to the full name when it is blank', () => {
  const subjectDetails = new Map([['cse-subject', { abbreviation: 'AIML' }]])
  assert.equal(getTimetableSubjectLabel({ subject_id: 'cse-subject', subject_name: 'Artificial Intelligence and Machine Learning' }, subjectDetails), 'AIML')
  assert.equal(getTimetableSubjectLabel({ abbreviation: '  ', subject_name: 'Operating Systems' }), 'Operating Systems')
})

test('CSE and Mechanical timetable entries resolve to their own abbreviations without exposing code or faculty', () => {
  const cases = [
    { branch_name: 'CSE', subject_code: 'CS301', subject_name: 'Artificial Intelligence and Machine Learning', abbreviation: 'AIML', faculty_name: 'CSE Faculty' },
    { branch_name: 'Mechanical', subject_code: 'ME402', subject_name: 'Manufacturing Processes Laboratory', abbreviation: 'MPL-LAB', faculty_name: 'Mechanical Faculty' },
  ]
  for (const entry of cases) {
    assert.equal(getTimetableSubjectLabel(entry), entry.abbreviation, `${entry.branch_name} preview label`)
    assert.notEqual(getTimetableSubjectLabel(entry), entry.subject_code)
    assert.notEqual(getTimetableSubjectLabel(entry), entry.faculty_name)
  }
})
