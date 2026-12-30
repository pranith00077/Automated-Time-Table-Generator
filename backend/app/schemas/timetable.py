"""Schemas for timetable readiness validation."""

from math import isfinite
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator


class TimetableValidationRequest(BaseModel):
    branch_id: UUID
    section_ids: list[UUID] = Field(min_length=1, description="Class-section UUIDs to validate.")


class ValidationIssue(BaseModel):
    code: str
    message: str
    severity: Literal["error", "warning"]
    section_id: UUID | None = None
    subject_id: UUID | None = None
    faculty_id: UUID | None = None
    classroom_id: UUID | None = None


class TimetableValidationSummary(BaseModel):
    sections: int
    subjects: int
    faculty: int
    classrooms: int
    configured_time_slots: int
    break_slots: int
    available_teaching_slots: int


class SectionSubjectMatch(BaseModel):
    section_id: UUID
    section_name: str
    branch_id: UUID | None
    branch_code: str | None = None
    year_of_study: int
    semester_number: int
    active_subjects: list[dict]
    inactive_subjects: list[dict]


class TimetableValidationResponse(BaseModel):
    ready: bool
    errors: list[ValidationIssue]
    warnings: list[ValidationIssue]
    summary: TimetableValidationSummary
    section_subject_matches: list[SectionSubjectMatch]


class AssignedFaculty(BaseModel):
    faculty_id: UUID
    faculty_name: str


class TimetableGenerationRequest(BaseModel):
    branch_id: UUID
    academic_year_id: UUID
    section_ids: list[UUID] = Field(min_length=1, description="Class-section UUIDs to schedule.")


class GeneratedTimetableEntry(BaseModel):
    section_id: UUID
    section_name: str
    section_activity_assignment_id: UUID | None = None
    custom_activity_id: UUID | None = None
    custom_activity_name: str | None = None
    subject_id: UUID | None = None
    subject_code: str = ""
    subject_name: str
    subject_type: Literal["theory", "lab"] | None = None
    activity_type: Literal["normal", "library", "no_class", "seminar"] = "normal"
    faculty_id: UUID | None = None
    faculty_name: str | None = None
    assistant_faculty: list[AssignedFaculty] = Field(default_factory=list)
    classroom_id: UUID | None = None
    room_code: str | None = None
    room_name: str | None = None
    day_of_week: int
    period_number: int
    period_count: int
    start_time: str
    end_time: str


class GeneratedTeachingSlot(BaseModel):
    day_of_week: int
    slot_order: int | None = None
    period_number: int | None = None
    start_time: str
    end_time: str


class SaveTimetableRequest(BaseModel):
    save_request_id: UUID
    branch_id: UUID
    academic_year_id: UUID
    section_ids: list[UUID] = Field(min_length=1)
    input_fingerprint: str = Field(pattern=r"^[0-9a-f]{64}$")
    entries: list[GeneratedTimetableEntry] = Field(min_length=1)


class TimetableEditEntry(BaseModel):
    """Editable identifiers and placement only; display metadata is server-owned."""
    section_id: UUID
    section_activity_assignment_id: UUID | None = None
    subject_id: UUID | None = None
    faculty_id: UUID | None = None
    classroom_id: UUID | None = None
    day_of_week: int = Field(ge=1)
    period_number: int = Field(ge=1)
    period_count: int = Field(ge=1)


class UpdateSavedTimetableRequest(BaseModel):
    branch_id: UUID
    entries: list[TimetableEditEntry] = Field(min_length=1)


class SectionPeriodDiagnostic(BaseModel):
    section_id: UUID
    section_name: str
    required_periods: int
    available_periods: int
    unused_periods_before_conflicts: int


class SubjectGenerationDiagnostic(BaseModel):
    section_id: UUID
    section_name: str
    subject_id: UUID
    subject_code: str
    subject_name: str
    subject_type: str
    activity_type: Literal["normal", "library", "no_class"] = "normal"
    required_periods: int
    consecutive_periods: int
    eligible_faculty: list[str]
    duplicate_faculty_mapping_count: int = 0
    resolved_classroom_id: UUID | None = None
    resolved_classroom_code: str | None = None
    classroom_valid: bool
    classroom_problem: str | None = None
    consecutive_lab_starts: int | None = None
    candidate_placements_per_block: list[int]
    candidate_starts_per_block: list[list[str]] = Field(default_factory=list)


class FacultyGenerationDiagnostic(BaseModel):
    faculty_id: UUID
    faculty_name: str
    weekly_limit: int | None = None
    assigned_subject_period_upper_bound: int
    available_teaching_periods: int
    workload_excess: int
    availability_shortfall: int


class CandidatePlacementDiagnostic(BaseModel):
    day_of_week: int
    start_period: int
    period_count: int
    slot_periods: list[int] = Field(default_factory=list)
    faculty_id: UUID | None = None
    assistant_faculty_ids: list[UUID] = Field(default_factory=list)
    classroom_id: UUID | None = None


class SessionBlockDiagnostic(BaseModel):
    section_id: UUID
    section_name: str
    subject_id: UUID
    subject_code: str
    block_index: int
    required_period_count: int
    candidate_placement_count: int
    candidate_starts: list[str]
    candidate_faculty_ids: list[UUID]
    candidate_placements: list[CandidatePlacementDiagnostic] = Field(default_factory=list)
    candidate_count_after_saved_conflicts: int | None = None
    saved_cross_branch_conflicts: list[str] = Field(default_factory=list)


class SessionPairConflictDiagnostic(BaseModel):
    first_section_name: str
    first_subject_code: str
    first_block_index: int
    second_section_name: str
    second_subject_code: str
    second_block_index: int
    candidate_pair_count: int
    compatible_pair_count: int
    conflict_pair_count: int
    conflict_categories: list[str]
    conflict_examples: list[str] = Field(default_factory=list)
    forced_pairwise_conflict: bool


class TimetableGenerationDiagnostics(BaseModel):
    section_periods: list[SectionPeriodDiagnostic] = Field(default_factory=list)
    subjects: list[SubjectGenerationDiagnostic] = Field(default_factory=list)
    session_blocks: list[SessionBlockDiagnostic] = Field(default_factory=list)
    faculty: list[FacultyGenerationDiagnostic] = Field(default_factory=list)
    solver_conflict_categories: list[str] = Field(default_factory=list)
    conflicting_session_blocks: list[SessionBlockDiagnostic] = Field(default_factory=list)
    session_pair_conflicts: list[SessionPairConflictDiagnostic] = Field(default_factory=list)
    notes: list[str] = Field(default_factory=list)


class TimetableQualityMetadata(BaseModel):
    score: int = Field(ge=0, le=100)
    ranking_method: str
    validated_candidate_count: int = Field(ge=1, le=8)
    feature_values: dict[str, float]
    penalty_points: dict[str, float]
    rule_score: int = Field(ge=0, le=100)
    training_note: str
    model_version: str | None = None
    training_status: Literal["activated", "fallback"] = "fallback"
    training_dataset_size: int = Field(default=0, ge=0)
    training_candidates: int = Field(default=0, ge=0)
    test_candidates: int = Field(default=0, ge=0)
    training_metrics: dict[str, float] = Field(default_factory=dict)
    training_seconds: float = Field(default=0.0, ge=0)
    training_metadata: dict[str, Any] = Field(default_factory=dict)


class TimetableGenerationResponse(BaseModel):
    status: Literal["OPTIMAL", "FEASIBLE", "INFEASIBLE", "NOT_READY", "UNKNOWN", "VALIDATION_FAILED"]
    message: str
    entries: list[GeneratedTimetableEntry] = Field(default_factory=list)
    teaching_slots: list[GeneratedTeachingSlot] = Field(default_factory=list)
    break_slots: list[GeneratedTeachingSlot] = Field(default_factory=list)
    period_model_version: int = 2
    input_fingerprint: str | None = None
    errors: list[ValidationIssue] = Field(default_factory=list)
    diagnostics: TimetableGenerationDiagnostics | None = None
    quality: TimetableQualityMetadata | None = None
    generation_group_id: UUID | None = None
    candidate_signature: str | None = None
    sections: int
    scheduled_periods: int
    solver_seconds: float
    generation_seconds: float = 0.0


class TimetableCandidateFeedbackRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    generation_group_id: UUID
    candidate_signature: str = Field(pattern=r"^[0-9a-f]{64}$")
    rating: int = Field(strict=True, ge=1, le=5)
    comments: str | None = Field(default=None, max_length=4000)
    categories: dict[str, bool | int | float | str] = Field(default_factory=dict)

    @field_validator("categories")
    @classmethod
    def validate_categories(cls, categories: dict[str, bool | int | float | str]) -> dict[str, bool | int | float | str]:
        if len(categories) > 32:
            raise ValueError("At most 32 feedback categories may be submitted.")
        for name, value in categories.items():
            if not name.strip() or len(name) > 64:
                raise ValueError("Feedback category names must contain 1 to 64 characters.")
            if isinstance(value, float) and not isfinite(value):
                raise ValueError("Feedback category numbers must be finite.")
            if isinstance(value, str) and len(value) > 500:
                raise ValueError("Feedback category text must not exceed 500 characters.")
        return categories


class TimetableCandidateFeedbackResponse(BaseModel):
    id: UUID
    generation_group_id: UUID
    candidate_signature: str
    reviewer_type: Literal["administrator", "faculty"]
    rating: int
    rubric_version: str
    submitted_at: str


class SavedTimetableSection(BaseModel):
    section_id: UUID
    section_name: str
    branch_id: UUID | None = None
    branch_name: str = ""
    year_of_study: int
    semester_number: int


class SavedTimetableSummary(BaseModel):
    id: UUID
    academic_year_id: UUID | None = None
    academic_year_name: str
    created_at: str
    version_number: int
    status: str
    sections: list[SavedTimetableSection] = Field(default_factory=list)


class SavedTimetableResponse(SavedTimetableSummary):
    input_fingerprint: str
    entries: list[GeneratedTimetableEntry] = Field(default_factory=list)
    teaching_slots: list[GeneratedTeachingSlot] = Field(default_factory=list)
    break_slots: list[GeneratedTeachingSlot] = Field(default_factory=list)
    period_model_version: int = 1
