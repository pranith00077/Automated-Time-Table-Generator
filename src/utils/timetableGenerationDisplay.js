const QUALITY_BREAKDOWN_LABELS = {
  section_daily_imbalance: 'Uneven section days',
  faculty_daily_imbalance: 'Uneven faculty days',
  section_gaps: 'Section timetable gaps',
  faculty_idle_gaps: 'Faculty idle gaps',
  repeated_subject_same_day: 'Repeated same-day subject sessions',
  early_period_use: 'Early-period use',
  late_period_use: 'Late-period use',
}

export function getTimetableQualityDisplay(quality) {
  if (!quality || typeof quality.score !== 'number' || !Number.isFinite(quality.score)) return null

  const penaltyPoints = quality.penalty_points
  const breakdownAvailable = penaltyPoints && typeof penaltyPoints === 'object' && !Array.isArray(penaltyPoints)
  const breakdown = breakdownAvailable
    ? Object.entries(QUALITY_BREAKDOWN_LABELS)
      .map(([key, label]) => ({ label, points: penaltyPoints[key] }))
      .filter((item) => typeof item.points === 'number' && Number.isFinite(item.points) && item.points > 0)
      .sort((left, right) => right.points - left.points)
    : []

  return {
    score: quality.score,
    trainingStatus: quality.training_status === 'activated' && typeof quality.model_version === 'string'
      ? 'activated'
      : 'fallback',
    modelVersion: typeof quality.model_version === 'string' ? quality.model_version : null,
    trainingDatasetSize: Number.isInteger(quality.training_dataset_size) ? quality.training_dataset_size : 0,
    trainingNote: typeof quality.training_note === 'string' ? quality.training_note : '',
    ruleScore: typeof quality.rule_score === 'number' && Number.isFinite(quality.rule_score)
      ? quality.rule_score
      : null,
    breakdown,
    breakdownAvailable: Boolean(breakdownAvailable),
  }
}

export function getTimetableGenerationSeconds(generation) {
  const generationSeconds = generation?.generation_seconds
  if (typeof generationSeconds === 'number' && Number.isFinite(generationSeconds) && generationSeconds >= 0) {
    return generationSeconds
  }

  const solverSeconds = generation?.solver_seconds
  return typeof solverSeconds === 'number' && Number.isFinite(solverSeconds) && solverSeconds >= 0
    ? solverSeconds
    : null
}
