import assert from 'node:assert/strict'
import test from 'node:test'

import { getTimetableGenerationSeconds, getTimetableQualityDisplay } from './timetableGenerationDisplay.js'

test('quality display uses the score and readable penalty labels', () => {
  const display = getTimetableQualityDisplay({
    score: 84,
    ranking_method: 'random_forest_genuine_feedback',
    training_status: 'activated',
    model_version: 'feedback-rf-v1-test',
    training_dataset_size: 32,
    validated_candidate_count: 5,
    feature_values: { section_gaps: 0.5 },
    penalty_points: { section_gaps: 10, early_period_use: 0, faculty_idle_gaps: 6.25 },
    rule_score: 82,
    training_note: 'evaluation_passed',
  })

  assert.deepEqual(display, {
    score: 84,
    trainingStatus: 'activated',
    modelVersion: 'feedback-rf-v1-test',
    trainingDatasetSize: 32,
    trainingNote: 'evaluation_passed',
    ruleScore: 82,
    breakdown: [
      { label: 'Section timetable gaps', points: 10 },
      { label: 'Faculty idle gaps', points: 6.25 },
    ],
    breakdownAvailable: true,
  })
})

test('missing quality metadata returns no panel data', () => {
  assert.equal(getTimetableQualityDisplay(undefined), null)
  assert.equal(getTimetableQualityDisplay(null), null)
  assert.equal(getTimetableQualityDisplay({ score: '84' }), null)
})

test('generation time falls back to solver-only time for older responses', () => {
  assert.equal(getTimetableGenerationSeconds({ solver_seconds: 2.75 }), 2.75)
})

test('generation time prefers end-to-end time when both fields exist', () => {
  assert.equal(getTimetableGenerationSeconds({ generation_seconds: 3.5, solver_seconds: 1.25 }), 3.5)
})
