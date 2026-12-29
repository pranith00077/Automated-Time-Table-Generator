"""Administrator-only management of faculty to Supabase Auth mappings."""

from typing import Any
from uuid import UUID

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, ConfigDict

from app.core.auth import AdminSupabase

router = APIRouter(prefix="/admin/faculty-mappings", tags=["faculty identity mappings"])


class FacultyMappingInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    faculty_id: UUID
    auth_user_id: UUID


class FacultyMapping(BaseModel):
    id: UUID
    faculty_id: UUID
    auth_user_id: UUID
    faculty_name: str
    employee_code: str
    created_at: str


class FacultyMappingOptions(BaseModel):
    mappings: list[FacultyMapping]
    faculty: list[dict[str, Any]]


def _database_error(error: Exception) -> HTTPException:
    code = str(getattr(error, "code", "") or "")
    if code == "23505":
        return HTTPException(status_code=409, detail="That faculty record or Auth user is already mapped.")
    if code == "23503":
        return HTTPException(status_code=422, detail="Choose an existing faculty record and an existing Supabase Auth user.")
    if code == "42501":
        return HTTPException(status_code=403, detail="Supabase denied this faculty mapping operation.")
    return HTTPException(status_code=503, detail="Faculty identity mappings could not be updated.")


def _mapping_rows(client) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    try:
        mappings = (
            client.table("faculty_user_mappings")
            .select("id, faculty_id, auth_user_id, created_at")
            .order("created_at", desc=True)
            .execute()
            .data
            or []
        )
        faculty = (
            client.table("faculty")
            .select("id, full_name, employee_code, is_active")
            .order("full_name")
            .execute()
            .data
            or []
        )
    except Exception:
        raise HTTPException(status_code=503, detail="Faculty identity mappings could not be loaded.") from None

    faculty_by_id = {str(row["id"]): row for row in faculty}
    normalized = []
    for mapping in mappings:
        faculty_row = faculty_by_id.get(str(mapping.get("faculty_id")), {})
        normalized.append({
            **mapping,
            "faculty_name": str(faculty_row.get("full_name") or "Unknown faculty"),
            "employee_code": str(faculty_row.get("employee_code") or ""),
        })
    return normalized, faculty


@router.get("", response_model=FacultyMappingOptions)
def list_faculty_mappings(client: AdminSupabase) -> FacultyMappingOptions:
    mappings, faculty = _mapping_rows(client)
    return FacultyMappingOptions(mappings=mappings, faculty=faculty)


@router.post("", response_model=FacultyMapping, status_code=status.HTTP_201_CREATED)
def create_faculty_mapping(request: FacultyMappingInput, client: AdminSupabase) -> FacultyMapping:
    try:
        result = (
            client.table("faculty_user_mappings")
            .insert({"faculty_id": str(request.faculty_id), "auth_user_id": str(request.auth_user_id)})
            .select("id, faculty_id, auth_user_id, created_at")
            .single()
            .execute()
        )
        row = result.data
        faculty = client.table("faculty").select("full_name, employee_code").eq("id", str(request.faculty_id)).single().execute().data or {}
        return FacultyMapping(**row, faculty_name=str(faculty.get("full_name") or ""), employee_code=str(faculty.get("employee_code") or ""))
    except HTTPException:
        raise
    except Exception as error:
        raise _database_error(error) from None


@router.put("/{mapping_id}", response_model=FacultyMapping)
def update_faculty_mapping(mapping_id: UUID, request: FacultyMappingInput, client: AdminSupabase) -> FacultyMapping:
    try:
        result = (
            client.table("faculty_user_mappings")
            .update({"faculty_id": str(request.faculty_id), "auth_user_id": str(request.auth_user_id)})
            .eq("id", str(mapping_id))
            .select("id, faculty_id, auth_user_id, created_at")
            .maybe_single()
            .execute()
        )
        if not result.data:
            raise HTTPException(status_code=404, detail="Faculty identity mapping not found.")
        row = result.data
        faculty = client.table("faculty").select("full_name, employee_code").eq("id", str(request.faculty_id)).single().execute().data or {}
        return FacultyMapping(**row, faculty_name=str(faculty.get("full_name") or ""), employee_code=str(faculty.get("employee_code") or ""))
    except HTTPException:
        raise
    except Exception as error:
        raise _database_error(error) from None


@router.delete("/{mapping_id}")
def delete_faculty_mapping(mapping_id: UUID, client: AdminSupabase) -> dict[str, bool]:
    try:
        result = (
            client.table("faculty_user_mappings")
            .delete()
            .eq("id", str(mapping_id))
            .select("id")
            .maybe_single()
            .execute()
        )
    except Exception as error:
        raise _database_error(error) from None
    if not result.data:
        raise HTTPException(status_code=404, detail="Faculty identity mapping not found.")
    return {"deleted": True}
