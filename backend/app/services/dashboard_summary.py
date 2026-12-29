"""Administrator dashboard aggregates backed by the authenticated database client."""

from typing import Any

from fastapi import HTTPException
from supabase import Client

from app.services.timetable_quality import dashboard_feedback_model_status


def _count(client: Client, table: str, branch_id: str | None = None) -> int:
    query = client.table(table).select("id", count="exact", head=True)
    if branch_id is not None:
        query = query.eq("branch_id", branch_id)
    response = query.execute()
    if response.count is None:
        raise RuntimeError(f"Exact count unavailable for {table}.")
    return int(response.count)


def get_dashboard_summary(client: Client) -> dict[str, Any]:
    """Return compact totals and recent activity without personal identifiers."""
    try:
        branches = client.table("branches").select("id, code, name").order("name").execute().data or []
        stats = {
            "faculty": _count(client, "faculty"),
            "subjects": _count(client, "subjects"),
            "sections": _count(client, "class_sections"),
            "classrooms": _count(client, "classrooms"),
            "saved_timetables": _count(client, "timetable_runs"),
            "feedback_submissions": _count(client, "timetable_candidate_feedback"),
        }

        branch_rows = []
        for branch in branches:
            branch_id = str(branch["id"])
            eligible_faculty = client.table("faculty_branches").select("faculty_id", count="exact", head=True).eq("branch_id", branch_id).execute()
            if eligible_faculty.count is None:
                raise RuntimeError("Exact faculty eligibility count unavailable.")
            branch_rows.append({
                "id": branch_id,
                "code": str(branch.get("code") or ""),
                "name": str(branch.get("name") or ""),
                "faculty": int(eligible_faculty.count),
                "subjects": _count(client, "subjects", branch_id),
                "sections": _count(client, "class_sections", branch_id),
            })

        generated = client.table("timetable_generation_candidates").select(
            "generation_group_id, created_at"
        ).order("created_at", desc=True).limit(80).execute().data or []
        recent_generated = []
        seen_groups: set[str] = set()
        for row in generated:
            group_id = str(row.get("generation_group_id") or "")
            if not group_id or group_id in seen_groups:
                continue
            seen_groups.add(group_id)
            recent_generated.append({"id": group_id, "created_at": str(row.get("created_at") or "")})
            if len(recent_generated) == 5:
                break

        recent_saved = client.table("timetable_runs").select(
            "id, run_name, created_at, status"
        ).order("created_at", desc=True).limit(5).execute().data or []

        recent_feedback = client.table("timetable_candidate_feedback").select(
            "id, reviewer_type, rating, submitted_at"
        ).order("submitted_at", desc=True).limit(5).execute().data or []

        reviewed_candidates: set[tuple[str, str]] = set()
        offset = 0
        page_size = 1000
        latest_feedback_at = str(recent_feedback[0].get("submitted_at") or "") if recent_feedback else None
        while True:
            page = client.table("timetable_candidate_feedback").select(
                "generation_group_id, candidate_signature"
            ).order("submitted_at", desc=True).range(offset, offset + page_size - 1).execute().data or []
            reviewed_candidates.update(
                (str(row["generation_group_id"]), str(row["candidate_signature"]))
                for row in page if row.get("generation_group_id") and row.get("candidate_signature")
            )
            if len(page) < page_size:
                break
            offset += page_size
    except Exception:
        raise HTTPException(status_code=503, detail="Dashboard summary data could not be loaded.") from None

    ml_status = dashboard_feedback_model_status(latest_feedback_at)
    ml_status["distinct_reviewed_candidates"] = len(reviewed_candidates)
    return {
        "stats": stats,
        "branches": branch_rows,
        "recent": {
            "generated": recent_generated,
            "saved": [
                {
                    "id": str(row.get("id") or ""),
                    "name": str(row.get("run_name") or "Saved timetable"),
                    "created_at": str(row.get("created_at") or ""),
                    "status": str(row.get("status") or ""),
                }
                for row in recent_saved
            ],
            "feedback": [
                {
                    "id": str(row.get("id") or ""),
                    "reviewer_type": str(row.get("reviewer_type") or ""),
                    "rating": int(row.get("rating") or 0),
                    "submitted_at": str(row.get("submitted_at") or ""),
                }
                for row in recent_feedback
            ],
        },
        "ml": ml_status,
    }
