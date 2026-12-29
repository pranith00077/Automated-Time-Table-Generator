"""Authenticated persistence for human feedback on generated candidates."""

from typing import Any, Literal
from uuid import UUID

from fastapi import HTTPException
from supabase import Client


RUBRIC_VERSION = "v1"


def list_faculty_feedback_candidates(client: Client, faculty_id: UUID) -> list[dict[str, Any]]:
    """Return complete previews only when they include the verified faculty member.

    Candidate-wide visibility is intentional so faculty can assess the complete
    timetable instead of receiving a partial schedule without context.
    """
    try:
        rows = (
            client.table("timetable_generation_candidates")
            .select("generation_group_id, candidate_signature, candidate_snapshot, created_at")
            .contains("faculty_ids", [str(faculty_id)])
            .order("created_at", desc=True)
            .limit(25)
            .execute()
            .data
            or []
        )
    except Exception:
        raise HTTPException(status_code=503, detail="Generated timetable candidates could not be loaded.") from None

    candidates = []
    for row in rows:
        snapshot = row.get("candidate_snapshot")
        entries = snapshot.get("entries") if isinstance(snapshot, dict) else None
        if not isinstance(entries, list) or not entries:
            continue
        candidates.append({
            "generation_group_id": str(row["generation_group_id"]),
            "candidate_signature": str(row["candidate_signature"]),
            "entries": entries,
            "created_at": str(row.get("created_at") or ""),
        })
    return candidates


def list_administrator_feedback_history(
    client: Client,
    *,
    branch_id: UUID | None = None,
    generation_group_id: UUID | None = None,
    candidate_signature: str | None = None,
) -> dict[str, Any]:
    """Load read-only feedback history and its registered candidate previews.

    The caller must be an administrator-scoped Supabase client. All records are
    paged so the history endpoint does not silently stop at PostgREST's row cap.
    """
    feedback_rows: list[dict[str, Any]] = []
    offset = 0
    page_size = 1000
    try:
        while True:
            page = (
                client.table("timetable_candidate_feedback")
                .select("id, generation_group_id, candidate_signature, reviewer_auth_user_id, reviewer_type, faculty_id, rating, comments, categories, feature_snapshot, rubric_version, submitted_at")
                .order("submitted_at", desc=True)
                .range(offset, offset + page_size - 1)
                .execute()
                .data
                or []
            )
            feedback_rows.extend(page)
            if len(page) < page_size:
                break
            offset += page_size

        branches = client.table("branches").select("id, code, name").order("name").execute().data or []
        branch_by_id = {str(row["id"]): row for row in branches}
        group_ids = list({str(row["generation_group_id"]) for row in feedback_rows})
        candidates = []
        for start in range(0, len(group_ids), 100):
            group_page = group_ids[start:start + 100]
            if not group_page:
                continue
            candidates.extend(
                client.table("timetable_generation_candidates")
                .select("generation_group_id, candidate_signature, candidate_snapshot, created_at")
                .in_("generation_group_id", group_page)
                .execute()
                .data
                or []
            )

        section_ids: set[str] = set()
        for candidate in candidates:
            snapshot = candidate.get("candidate_snapshot")
            entries = snapshot.get("entries") if isinstance(snapshot, dict) else None
            for entry in entries if isinstance(entries, list) else []:
                if entry.get("section_id"):
                    section_ids.add(str(entry["section_id"]))
        sections = []
        section_id_values = list(section_ids)
        for start in range(0, len(section_id_values), 100):
            sections.extend(
                client.table("class_sections")
                .select("id, branch_id")
                .in_("id", section_id_values[start:start + 100])
                .execute()
                .data
                or []
            )
        section_branch_ids: dict[str, set[str]] = {}
        for section in sections:
            if section.get("branch_id"):
                section_branch_ids.setdefault(str(section["id"]), set()).add(str(section["branch_id"]))

        faculty_ids = list({str(row["faculty_id"]) for row in feedback_rows if row.get("faculty_id")})
        faculty = []
        for start in range(0, len(faculty_ids), 100):
            faculty.extend(
                client.table("faculty")
                .select("id, full_name, employee_code")
                .in_("id", faculty_ids[start:start + 100])
                .execute()
                .data
                or []
            )
    except Exception:
        raise HTTPException(status_code=503, detail="Administrator feedback history could not be loaded.") from None

    faculty_by_id = {str(row["id"]): row for row in faculty}
    candidate_by_key: dict[tuple[str, str], dict[str, Any]] = {}
    for row in candidates:
        snapshot = row.get("candidate_snapshot")
        snapshot = snapshot if isinstance(snapshot, dict) else {}
        entries = snapshot.get("entries") if isinstance(snapshot.get("entries"), list) else []
        resolved_branches = {str(snapshot["branch_id"])} if snapshot.get("branch_id") else set()
        if not resolved_branches:
            for entry in entries:
                resolved_branches.update(section_branch_ids.get(str(entry.get("section_id")), set()))
        resolved_branch_id = next(iter(resolved_branches)) if len(resolved_branches) == 1 else None
        branch = branch_by_id.get(resolved_branch_id or "", {})
        candidate_by_key[(str(row["generation_group_id"]), str(row["candidate_signature"]))] = {
            "generation_group_id": str(row["generation_group_id"]),
            "candidate_signature": str(row["candidate_signature"]),
            "branch_id": resolved_branch_id,
            "branch_code": str(branch.get("code") or ""),
            "branch_name": str(branch.get("name") or "Unknown branch"),
            "entries": entries,
            "created_at": str(row.get("created_at") or ""),
        }

    feedback = []
    used_candidates: dict[tuple[str, str], dict[str, Any]] = {}
    for row in feedback_rows:
        key = (str(row["generation_group_id"]), str(row["candidate_signature"]))
        candidate = candidate_by_key.get(key)
        if candidate is None:
            continue
        if branch_id and candidate["branch_id"] != str(branch_id):
            continue
        if generation_group_id and key[0] != str(generation_group_id):
            continue
        if candidate_signature and key[1] != candidate_signature:
            continue
        used_candidates[key] = candidate
        reviewer = faculty_by_id.get(str(row.get("faculty_id") or ""), {})
        feedback.append({
            **row,
            "reviewer_auth_user_id": str(row["reviewer_auth_user_id"]),
            "faculty_id": str(row["faculty_id"]) if row.get("faculty_id") else None,
            "reviewer_name": str(reviewer.get("full_name") or "") if row.get("faculty_id") else "",
            "reviewer_employee_code": str(reviewer.get("employee_code") or "") if row.get("faculty_id") else "",
            "generation_group_id": key[0],
            "candidate_signature": key[1],
            "candidate": candidate,
        })

    return {
        "branches": [
            {"id": str(row["id"]), "code": str(row.get("code") or ""), "name": str(row.get("name") or "")}
            for row in branches
        ],
        "candidates": list(used_candidates.values()),
        "feedback": feedback,
    }


def _is_duplicate_error(error: Exception) -> bool:
    code = getattr(error, "code", None)
    if isinstance(code, str) and code == "23505":
        return True
    details = getattr(error, "details", None)
    message = " ".join(str(value or "") for value in (error, details))
    return "23505" in message or "timetable_candidate_feedback_once_per_reviewer" in message


def _is_rls_error(error: Exception) -> bool:
    code = getattr(error, "code", None)
    details = getattr(error, "details", None)
    message = " ".join(str(value or "") for value in (error, details))
    return (isinstance(code, str) and code == "42501") or "42501" in message or "row-level security" in message.lower()


def submit_timetable_candidate_feedback(
    client: Client,
    *,
    generation_group_id: UUID,
    candidate_signature: str,
    reviewer_auth_user_id: UUID,
    reviewer_type: Literal["administrator", "faculty"],
    rating: int,
    comments: str | None,
    categories: dict[str, Any],
    faculty_id: UUID | None = None,
) -> dict[str, Any]:
    """Copy server-registered features and insert feedback under caller RLS."""
    if not 1 <= rating <= 5:
        raise HTTPException(status_code=422, detail="rating must be between 1 and 5.")
    if reviewer_type == "administrator" and faculty_id is not None:
        raise HTTPException(status_code=422, detail="Administrator feedback cannot include faculty_id.")
    if reviewer_type == "faculty" and faculty_id is None:
        raise HTTPException(status_code=422, detail="Faculty feedback requires the authenticated faculty mapping.")

    try:
        candidates = (
            client.table("timetable_generation_candidates")
            .select("generation_group_id, candidate_signature, faculty_ids, feature_snapshot")
            .eq("generation_group_id", str(generation_group_id))
            .eq("candidate_signature", candidate_signature)
            .limit(1)
            .execute()
            .data
            or []
        )
    except Exception:
        raise HTTPException(status_code=503, detail="Unable to verify the generated timetable candidate.") from None
    if len(candidates) != 1:
        raise HTTPException(status_code=404, detail="The generated timetable candidate was not found or is not available to this reviewer.")

    candidate = candidates[0]
    feature_snapshot = candidate.get("feature_snapshot")
    faculty_ids = candidate.get("faculty_ids") or []
    if not isinstance(feature_snapshot, dict) or not feature_snapshot:
        raise HTTPException(status_code=409, detail="The generated candidate has no valid quality feature snapshot.")
    if reviewer_type == "faculty" and str(faculty_id) not in {str(value) for value in faculty_ids}:
        raise HTTPException(status_code=403, detail="Faculty feedback is limited to candidates involving the authenticated faculty member.")

    payload = {
        "generation_group_id": str(generation_group_id),
        "candidate_signature": candidate_signature,
        "reviewer_auth_user_id": str(reviewer_auth_user_id),
        "reviewer_type": reviewer_type,
        "faculty_id": str(faculty_id) if faculty_id else None,
        "rating": rating,
        "comments": comments,
        "categories": categories,
        "feature_snapshot": feature_snapshot,
        "rubric_version": RUBRIC_VERSION,
    }
    try:
        result = client.table("timetable_candidate_feedback").insert(payload).execute()
        rows = result.data or []
        if len(rows) != 1:
            raise RuntimeError("Feedback insert did not return one record.")
        return rows[0]
    except Exception as error:
        if _is_duplicate_error(error):
            raise HTTPException(status_code=409, detail="You have already submitted feedback for this candidate.") from None
        if _is_rls_error(error):
            raise HTTPException(status_code=403, detail="The feedback submission is not authorized by database policy.") from None
        raise HTTPException(status_code=503, detail="Unable to save timetable candidate feedback.") from None
