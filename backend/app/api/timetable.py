"""Timetable API routes."""

from uuid import UUID

from fastapi import APIRouter
from fastapi import Query

from app.core.auth import AdminSupabase
from app.schemas.timetable import (
    TimetableGenerationRequest,
    TimetableGenerationResponse,
    TimetableValidationRequest,
    TimetableValidationResponse,
    SaveTimetableRequest,
    SavedTimetableResponse,
    SavedTimetableSummary,
    UpdateSavedTimetableRequest,
)
from app.services.timetable_generation import generate_timetable_preview
from app.services.timetable_persistence import (
    get_saved_timetable,
    get_saved_timetable_edit_options,
    list_saved_timetables,
    save_timetable_run,
    update_saved_timetable_run,
    get_faculty_timetable,
)
from app.services.timetable_validation import validate_timetable_inputs

router = APIRouter(prefix="/timetable", tags=["timetable"])


@router.get("/faculty")
def faculty_timetable(client: AdminSupabase, branch_id: UUID = Query(...), academic_year_id: UUID | None = Query(default=None), faculty_id: UUID | None = Query(default=None)) -> dict:
    """Read a faculty schedule from saved timetable snapshots only."""
    if (academic_year_id is None) != (faculty_id is None):
        from fastapi import HTTPException
        raise HTTPException(status_code=422, detail="academic_year_id and faculty_id must be supplied together.")
    return get_faculty_timetable(client, branch_id, academic_year_id, faculty_id)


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


@router.get("/saved/{run_id}", response_model=SavedTimetableResponse)
def saved_timetable(run_id: UUID, client: AdminSupabase, branch_id: UUID = Query(...)) -> SavedTimetableResponse:
    """Load a saved timetable snapshot without invoking CP-SAT."""
    return get_saved_timetable(client, run_id, branch_id)
