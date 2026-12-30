import assert from 'node:assert/strict'
import test from 'node:test'
import { generateSubjectAbbreviation } from './subjectAbbreviation.js'

test('generates initials from subject names and skips common connecting words', () => {
  assert.equal(generateSubjectAbbreviation('Artificial Intelligence'), 'AI')
  assert.equal(generateSubjectAbbreviation('Database Management Systems'), 'DBMS')
  assert.equal(generateSubjectAbbreviation('Computer Networks'), 'CN')
  assert.equal(generateSubjectAbbreviation('Artificial Intelligence and Machine Learning'), 'AIML')
  assert.equal(generateSubjectAbbreviation('Design of the Internet in Practice'), 'DIP')
})

test('adds one lab suffix based on subject type or a lab word in the name', () => {
  assert.equal(generateSubjectAbbreviation('Artificial Intelligence Lab', 'lab'), 'AI-LAB')
  assert.equal(generateSubjectAbbreviation('Database Management Systems', 'lab'), 'DBMS-LAB')
  assert.equal(generateSubjectAbbreviation('Computer Networks Lab', 'theory'), 'CN-LAB')
  assert.equal(generateSubjectAbbreviation('Database Management Systems Lab-Lab', 'lab'), 'DBMS-LAB')
})
