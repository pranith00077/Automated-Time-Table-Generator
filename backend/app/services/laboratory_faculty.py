"""Section-specific primary and assistant faculty assignments for labs."""

from typing import Any
from uuid import UUID

from fastapi import HTTPException
from supabase import Client


def load_laboratory_assignments(client: Client, section_ids: list[str] | set[str]) -> list[dict[str, Any]]:
    ids = sorted({str(value) for value in section_ids if value})
    if not ids:
        return []
    try:
        rows = client.table("laboratory_faculty_assignments").select(
            "id, section_id, subject_id, primary_faculty_id"
        ).in_("section_id", ids).execute().data or []
        assignment_ids = [str(row["id"]) for row in rows if row.get("id")]
        assistants = client.table("laboratory_assistant_faculty").select(
            "assignment_id, faculty_id"
        ).in_("assignment_id", assignment_ids).execute().data or [] if assignment_ids else []
    except Exception:
        raise HTTPException(status_code=503, detail="Laboratory faculty assignments could not be loaded. Review the laboratory faculty migration and administrator access.") from None
    assistant_ids: dict[str, list[str]] = {}
    for row in assistants:
        assistant_ids.setdefault(str(row.get("assignment_id")), []).append(str(row.get("faculty_id")))
    return [{
        "id": str(row["id"]),
        "section_id": str(row["section_id"]),
        "subject_id": str(row["subject_id"]),
        "primary_faculty_id": str(row["primary_faculty_id"]),
        "assistant_faculty_ids": sorted(assistant_ids.get(str(row["id"]), [])),
    } for row in rows]


def get_laboratory_faculty_options(client: Client, branch_id: UUID) -> dict[str, Any]:
    try:
        sections = client.table("class_sections").select(
            "id, branch_id, academic_year_id, year_of_study, semester_number, section_name"
        ).eq("branch_id", str(branch_id)).execute().data or []
        subjects = client.table("subjects").select(
            "id, branch_id, subject_code, subject_name, subject_type, activity_type, year_of_study, semester_number, is_active"
        ).eq("branch_id", str(branch_id)).eq("subject_type", "lab").eq("activity_type", "normal").execute().data or []
        eligible = client.table("faculty_branches").select("faculty_id").eq("branch_id", str(branch_id)).execute().data or []
        faculty = client.table("faculty").select("id, full_name, employee_code, is_active").order("full_name").execute().data or []
    except Exception:
        raise HTTPException(status_code=503, detail="Laboratory assignment options could not be loaded.") from None

    eligible_ids = {str(row.get("faculty_id")) for row in eligible}
    active_faculty = [{
        "id": str(row["id"]), "full_name": str(row.get("full_name") or ""),
        "employee_code": str(row.get("employee_code") or ""),
    } for row in faculty if row.get("is_active") is True and str(row.get("id")) in eligible_ids]
    names = {str(row["id"]): str(row.get("full_name") or "") for row in faculty}
    assignments = load_laboratory_assignments(client, [str(row["id"]) for row in sections])
    by_offering = {(row["section_id"], row["subject_id"]): row for row in assignments}
    offerings = []
    for section in sections:
        for subject in subjects:
            if (int(section.get("year_of_study") or 0), int(section.get("semester_number") or 0)) != (
                int(subject.get("year_of_study") or 0), int(subject.get("semester_number") or 0)
            ):
                continue
            assignment = by_offering.get((str(section["id"]), str(subject["id"])))
            primary_id = assignment.get("primary_faculty_id") if assignment else None
            assistant_ids = assignment.get("assistant_faculty_ids", []) if assignment else []
            offerings.append({
                "section_id": str(section["id"]),
                "academic_year_id": str(section.get("academic_year_id") or ""),
                "section_name": str(section.get("section_name") or ""),
                "year_of_study": section.get("year_of_study"),
                "semester_number": section.get("semester_number"),
                "subject_id": str(subject["id"]),
                "subject_code": str(subject.get("subject_code") or ""),
                "subject_name": str(subject.get("subject_name") or ""),
                "is_active": subject.get("is_active") is True,
                "assignment_id": assignment.get("id") if assignment else None,
                "primary_faculty_id": primary_id,
                "primary_faculty_name": names.get(str(primary_id), "") if primary_id else "",
                "assistant_faculty": [{"faculty_id": faculty_id, "faculty_name": names.get(faculty_id, "")} for faculty_id in assistant_ids],
            })
    offerings.sort(key=lambda row: (row["year_of_study"], row["semester_number"], row["section_name"].casefold(), row["subject_code"].casefold()))
    return {"offerings": offerings, "faculty": active_faculty}


def save_laboratory_faculty_assignment(
    client: Client,
    branch_id: UUID,
    section_id: UUID,
    subject_id: UUID,
    primary_faculty_id: UUID,
    assistant_faculty_ids: list[UUID],
) -> str:
    all_faculty_ids = [str(primary_faculty_id), *(str(value) for value in assistant_faculty_ids)]
    if not assistant_faculty_ids:
        raise HTTPException(status_code=422, detail="Choose at least one assistant faculty member for a laboratory subject.")
    if len(set(all_faculty_ids)) != len(all_faculty_ids):
        raise HTTPException(status_code=422, detail="Primary faculty and assistant faculty must be different, and assistants cannot be duplicated.")
    try:
        section = client.table("class_sections").select(
            "id, branch_id, year_of_study, semester_number"
        ).eq("id", str(section_id)).maybe_single().execute().data
        subject = client.table("subjects").select(
            "id, branch_id, year_of_study, semester_number, subject_type, activity_type"
        ).eq("id", str(subject_id)).maybe_single().execute().data
        faculty_rows = client.table("faculty").select("id, is_active").in_("id", all_faculty_ids).execute().data or []
        eligibility = client.table("faculty_branches").select("faculty_id").eq("branch_id", str(branch_id)).in_("faculty_id", all_faculty_ids).execute().data or []
    except Exception:
        raise HTTPException(status_code=503, detail="Laboratory faculty assignment could not be validated.") from None

    if not section or str(section.get("branch_id")) != str(branch_id):
        raise HTTPException(status_code=422, detail="Choose a class section from the selected branch.")
    if not subject or str(subject.get("branch_id")) != str(branch_id) or (
        int(subject.get("year_of_study") or 0), int(subject.get("semester_number") or 0)
    ) != (int(section.get("year_of_study") or 0), int(section.get("semester_number") or 0)):
        raise HTTPException(status_code=422, detail="Choose a laboratory subject offered to the selected section and branch.")
    if str(subject.get("subject_type") or "").lower() != "lab" or str(subject.get("activity_type") or "normal").lower() != "normal":
        raise HTTPException(status_code=422, detail="Faculty role assignments can only be saved for normal laboratory subjects.")
    faculty_by_id = {str(row["id"]): row for row in faculty_rows}
    for faculty_id in all_faculty_ids:
        faculty = faculty_by_id.get(faculty_id)
        if not faculty:
            raise HTTPException(status_code=422, detail="One or more selected faculty records do not exist.")
        if faculty.get("is_active") is not True:
            raise HTTPException(status_code=422, detail="Only active faculty members can be assigned to a laboratory subject.")
    eligible_ids = {str(row.get("faculty_id")) for row in eligibility}
    if any(value not in eligible_ids for value in all_faculty_ids):
        raise HTTPException(status_code=422, detail="Every selected faculty member must be eligible for the selected branch.")

    try:
        result = client.rpc("save_laboratory_faculty_assignment", {
            "p_section_id": str(section_id),
            "p_subject_id": str(subject_id),
            "p_primary_faculty_id": str(primary_faculty_id),
            "p_assistant_faculty_ids": [str(value) for value in assistant_faculty_ids],
        }).execute()
        value = result.data[0] if isinstance(result.data, list) and result.data else result.data
        if not value:
            raise RuntimeError("Save RPC returned no assignment ID.")
        return str(value)
    except HTTPException:
        raise
    except Exception as error:
        code = str(getattr(error, "code", "") or "")
        if code == "42501":
            raise HTTPException(status_code=403, detail="Administrator access is required to update laboratory faculty assignments.") from None
        raise HTTPException(status_code=503, detail="Laboratory faculty assignment could not be saved. Check the migration and try again.") from None
