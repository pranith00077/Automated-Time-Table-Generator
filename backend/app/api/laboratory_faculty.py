"""Administrator endpoints for section-specific laboratory faculty roles."""

from uuid import UUID

from fastapi import APIRouter, Query
from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.core.auth import AdminSupabase
from app.services.laboratory_faculty import get_laboratory_faculty_options, save_laboratory_faculty_assignment

router = APIRouter(prefix="/timetable/laboratory-faculty", tags=["laboratory faculty"])


class LaboratoryFacultyAssignmentInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    branch_id: UUID
    section_id: UUID
    subject_id: UUID
    primary_faculty_id: UUID
    assistant_faculty_ids: list[UUID] = Field(min_length=1)

    @model_validator(mode="after")
    def faculty_roles_are_unique(self):
        combined = [self.primary_faculty_id, *self.assistant_faculty_ids]
        if len(set(combined)) != len(combined):
            raise ValueError("Primary faculty and assistants must be unique.")
        return self


@router.get("")
def laboratory_faculty_options(client: AdminSupabase, branch_id: UUID = Query(...)) -> dict:
    return get_laboratory_faculty_options(client, branch_id)


@router.put("")
def update_laboratory_faculty_assignment(request: LaboratoryFacultyAssignmentInput, client: AdminSupabase) -> dict[str, str]:
    assignment_id = save_laboratory_faculty_assignment(
        client, request.branch_id, request.section_id, request.subject_id,
        request.primary_faculty_id, request.assistant_faculty_ids,
    )
    return {"assignment_id": assignment_id}
