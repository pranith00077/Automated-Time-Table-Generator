"""Timetable API routes."""

from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query

from app.core.auth import AdminSupabase, FacultySupabase, bearer_scheme
from fastapi.security import HTTPAuthorizationCredentials
from app.schemas.timetable import (
    TimetableGenerationRequest,
    TimetableGenerationResponse,
    TimetableValidationRequest,
    TimetableValidationResponse,
    SaveTimetableRequest,
    SavedTimetableResponse,
    SavedTimetableSummary,
    UpdateSavedTimetableRequest,
    TimetableCandidateFeedbackResponse,
    TimetableCandidateFeedbackRequest,
)
from app.services.timetable_generation import generate_timetable_preview
from app.services.timetable_persistence import (
    get_saved_timetable,
    get_saved_timetable_edit_options,
    list_saved_timetables,
    save_timetable_run,
    update_saved_timetable_run,
    delete_saved_timetable_run,
    get_faculty_timetable,
    get_authenticated_faculty_timetable,
)
from app.services.timetable_validation import validate_timetable_inputs
from app.services.timetable_feedback import (
    list_administrator_feedback_history,
    list_faculty_feedback_candidates,
    submit_timetable_candidate_feedback,
)
from app.services.timetable_quality import feedback_training_client

router = APIRouter(prefix="/timetable", tags=["timetable"])


def _admin_auth_user_id(client, credentials: HTTPAuthorizationCredentials | None) -> UUID:
    if credentials is None or credentials.scheme.lower() != "bearer" or not credentials.credentials:
        raise HTTPException(status_code=401, detail="A valid Supabase access token is required.")
    try:
        response = client.auth.get_user(credentials.credentials)
        user = getattr(response, "user", None)
        return UUID(str(user.id))
    except Exception:
        raise HTTPException(status_code=503, detail="Unable to verify the administrator identity.") from None


def _feedback_response(row: dict) -> TimetableCandidateFeedbackResponse:
    return TimetableCandidateFeedbackResponse(
        id=UUID(str(row["id"])),
        generation_group_id=UUID(str(row["generation_group_id"])),
        candidate_signature=str(row["candidate_signature"]),
        reviewer_type=row["reviewer_type"],
        rating=int(row["rating"]),
        rubric_version=str(row["rubric_version"]),
        submitted_at=str(row["submitted_at"]),
    )


@router.post("/feedback/administrator", response_model=TimetableCandidateFeedbackResponse, status_code=201)
def submit_administrator_feedback(
    request: TimetableCandidateFeedbackRequest,
    client: AdminSupabase,
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
) -> TimetableCandidateFeedbackResponse:
    reviewer_id = _admin_auth_user_id(client, credentials)
    row = submit_timetable_candidate_feedback(
        client,
        generation_group_id=request.generation_group_id,
        candidate_signature=request.candidate_signature,
        reviewer_auth_user_id=reviewer_id,
        reviewer_type="administrator",
        rating=request.rating,
        comments=request.comments,
        categories=request.categories,
    )
    return _feedback_response(row)


@router.post("/feedback/faculty", response_model=TimetableCandidateFeedbackResponse, status_code=201)
def submit_faculty_feedback(
    request: TimetableCandidateFeedbackRequest,
    identity: FacultySupabase,
) -> TimetableCandidateFeedbackResponse:
    row = submit_timetable_candidate_feedback(
        identity.client,
        generation_group_id=request.generation_group_id,
        candidate_signature=request.candidate_signature,
        reviewer_auth_user_id=identity.auth_user_id,
        reviewer_type="faculty",
        faculty_id=identity.faculty_id,
        rating=request.rating,
        comments=request.comments,
        categories=request.categories,
    )
    return _feedback_response(row)


@router.get("/feedback/faculty/candidates")
def faculty_feedback_candidates(identity: FacultySupabase) -> list[dict]:
    """Return complete candidate previews that include the mapped faculty user."""
    return list_faculty_feedback_candidates(identity.client, identity.faculty_id)


@router.get("/feedback/administrator/history")
def administrator_feedback_history(
    client: AdminSupabase,
    branch_id: UUID | None = Query(default=None),
    generation_group_id: UUID | None = Query(default=None),
    candidate_signature: str | None = Query(default=None, pattern=r"^[0-9a-f]{64}$"),
) -> dict:
    """Return read-only feedback history to authenticated administrators only."""
    if (generation_group_id is None) != (candidate_signature is None):
        raise HTTPException(status_code=422, detail="generation_group_id and candidate_signature must be supplied together.")
    return list_administrator_feedback_history(
        client,
        branch_id=branch_id,
        generation_group_id=generation_group_id,
        candidate_signature=candidate_signature,
    )


@router.get("/faculty")
def faculty_timetable(client: AdminSupabase, branch_id: UUID = Query(...), academic_year_id: UUID | None = Query(default=None), faculty_id: UUID | None = Query(default=None), semester_number: int | None = Query(default=None, ge=1, le=2), year_of_study: int | None = Query(default=None, ge=1, le=4)) -> dict:
    """Read a faculty schedule from saved timetable snapshots only."""
    has_data_filter = any(value is not None for value in (academic_year_id, faculty_id, semester_number, year_of_study))
    if has_data_filter and any(value is None for value in (academic_year_id, faculty_id, year_of_study, semester_number)):
        raise HTTPException(status_code=422, detail="academic_year_id, faculty_id, year_of_study, and semester_number must be supplied together.")
    return get_faculty_timetable(client, branch_id, academic_year_id, faculty_id, semester_number, year_of_study)


@router.get("/faculty/me/options")
def faculty_timetable_self_options(identity: FacultySupabase) -> dict:
    """Return academic periods for the authenticated faculty account."""
    try:
        result = identity.client.rpc("get_faculty_timetable_options").execute()
        payload = result.data or {}
        if isinstance(payload, list):
            payload = payload[0] if payload else {}
        if not isinstance(payload, dict):
            raise ValueError("Faculty timetable options RPC returned an invalid payload.")
    except Exception:
        raise HTTPException(status_code=503, detail="Academic years could not be loaded.") from None
    return {"academic_years": payload.get("academic_years", []), "years_of_study": payload.get("years_of_study", []), "semesters": payload.get("semesters", [1, 2]),
            "default_academic_year_id": payload.get("default_academic_year_id"),
            "default_year_of_study": payload.get("default_year_of_study"), "default_semester": payload.get("default_semester")}


@router.get("/faculty/me")
def faculty_timetable_self(identity: FacultySupabase, academic_year_id: UUID = Query(...), year_of_study: int = Query(..., ge=1, le=4), semester_number: int = Query(..., ge=1, le=2)) -> dict:
    """Return saved timetable entries for the faculty identity mapped to this login."""
    return get_authenticated_faculty_timetable(identity.client, identity.faculty_id, academic_year_id, year_of_study, semester_number)


@router.post("/validate", response_model=TimetableValidationResponse)
def validate_timetable(request: TimetableValidationRequest, client: AdminSupabase) -> TimetableValidationResponse:
    """Check whether selected sections have enough valid scheduling inputs."""
    if len(set(request.section_ids)) != len(request.section_ids):
        from fastapi import HTTPException

        raise HTTPException(status_code=422, detail="section_ids must not contain duplicates.")
    return validate_timetable_inputs(client, request.section_ids, request.branch_id)


@router.post("/generate-preview", response_model=TimetableGenerationResponse)
def generate_preview(request: TimetableGenerationRequest, client: AdminSupabase) -> TimetableGenerationResponse:
    """Generate an in-memory CP-SAT timetable preview without saving it."""
    if len(set(request.section_ids)) != len(request.section_ids):
        from fastapi import HTTPException

        raise HTTPException(status_code=422, detail="section_ids must not contain duplicates.")
    with feedback_training_client(client):
        return generate_timetable_preview(client, request.academic_year_id, request.section_ids, request.branch_id)


@router.post("/save", response_model=SavedTimetableResponse)
def save_timetable(request: SaveTimetableRequest, client: AdminSupabase) -> SavedTimetableResponse:
    """Recheck freshness and persist a complete validated preview atomically."""
    return save_timetable_run(client, request)


@router.get("/saved", response_model=list[SavedTimetableSummary])
def saved_timetables(client: AdminSupabase, branch_id: UUID = Query(...)) -> list[SavedTimetableSummary]:
    """List saved timetable versions visible to this administrator."""
    return list_saved_timetables(client, branch_id)


@router.get("/saved/{run_id}/edit-options")
def saved_timetable_edit_options(run_id: UUID, client: AdminSupabase, branch_id: UUID = Query(...)) -> dict:
    """Load current subject, faculty, room, and slot options for a saved run's scope."""
    return get_saved_timetable_edit_options(client, run_id, branch_id)


@router.put("/saved/{run_id}", response_model=SavedTimetableResponse)
def update_saved_timetable(
    run_id: UUID,
    request: UpdateSavedTimetableRequest,
    client: AdminSupabase,
) -> SavedTimetableResponse:
    """Validate edits and atomically update an existing saved timetable in place."""
    return update_saved_timetable_run(client, run_id, request)


@router.delete("/saved/{run_id}", status_code=204)
def delete_saved_timetable(run_id: UUID, client: AdminSupabase) -> None:
    """Delete a saved version and its entries in one database transaction."""
    delete_saved_timetable_run(client, run_id)


@router.get("/saved/{run_id}", response_model=SavedTimetableResponse)
def saved_timetable(run_id: UUID, client: AdminSupabase, branch_id: UUID = Query(...)) -> SavedTimetableResponse:
    """Load a saved timetable snapshot without invoking CP-SAT."""
    return get_saved_timetable(client, run_id, branch_id)
