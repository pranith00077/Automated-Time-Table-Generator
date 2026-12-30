from typing import Any
from uuid import UUID

from fastapi import HTTPException
from supabase import Client

from app.services.time_intervals import intervals_overlap


def _snapshot_branch(run: dict[str, Any], entry: dict[str, Any]) -> str | None:
    snapshot = entry.get("entry_snapshot") if isinstance(entry.get("entry_snapshot"), dict) else {}
    direct = snapshot.get("branch_id") or entry.get("branch_id_snapshot") or entry.get("branch_id")
    if direct:
        return str(direct)
    section_id = str(entry.get("section_id") or snapshot.get("section_id") or "")
    return next((str(item["branch_id"]) for item in run.get("section_snapshots") or []
                 if str(item.get("section_id")) == section_id and item.get("branch_id")), None)


def _entry_interval(run: dict[str, Any], entry: dict[str, Any]) -> dict[str, Any] | None:
    snapshot = entry.get("entry_snapshot") if isinstance(entry.get("entry_snapshot"), dict) else {}
    start_time = snapshot.get("start_time") or entry.get("start_time")
    end_time = snapshot.get("end_time") or entry.get("end_time")
    day = entry.get("day_of_week") or snapshot.get("day_of_week")
    if start_time and end_time and day is not None:
        return {"day_of_week": day, "start_time": start_time, "end_time": end_time}

    try:
        day = int(day)
        first_period = int(entry.get("start_period") or snapshot.get("period_number"))
        duration = int(entry.get("duration_periods") or snapshot.get("period_count") or 1)
    except (TypeError, ValueError):
        return None
    slots = [slot for slot in run.get("teaching_slots_snapshot") or []
             if int(slot.get("day_of_week") or 0) == day and slot.get("period_number") is not None]
    by_period = {int(slot["period_number"]): slot for slot in slots}
    covered = [by_period.get(first_period + offset) for offset in range(duration)]
    if not covered or any(slot is None for slot in covered):
        return None
    return {"day_of_week": day, "start_time": covered[0].get("start_time"), "end_time": covered[-1].get("end_time")}


def saved_cross_branch_occupancies(
    client: Client,
    academic_year_id: UUID,
    branch_id: UUID,
    ignore_run_id: UUID | None = None,
) -> list[dict[str, Any]]:
    try:
        runs = client.table("timetable_runs").select(
            "id, academic_year_id, save_request_id, created_at, version_number, section_ids_snapshot, section_snapshots, teaching_slots_snapshot"
        ).eq("academic_year_id", str(academic_year_id)).execute().data or []
        run_by_id = {str(run["id"]): run for run in runs if run.get("save_request_id")
                     and str(run.get("id")) != str(ignore_run_id)}
        if not run_by_id:
            return []
        entries = client.table("timetable_entries").select(
            "id, timetable_run_id, section_id, faculty_id, classroom_id, day_of_week, start_period, duration_periods, entry_snapshot"
        ).in_("timetable_run_id", list(run_by_id)).execute().data or []
        unresolved_section_ids = {
            str(entry.get("section_id")) for entry in entries
            if entry.get("section_id") and str(entry.get("timetable_run_id")) in run_by_id
            and _snapshot_branch(run_by_id[str(entry["timetable_run_id"])], entry) is None
        }
        live_branch_by_section = {
            str(row.get("id")): str(row.get("branch_id"))
            for row in (client.table("class_sections").select("id, branch_id").in_("id", list(unresolved_section_ids)).execute().data or [])
            if row.get("id") and row.get("branch_id")
        } if unresolved_section_ids else {}
    except Exception:
        raise HTTPException(status_code=503, detail="Could not verify shared resource conflicts against saved branch timetables.") from None

    latest_run_by_section: dict[str, str] = {}
    ordered_runs = sorted(run_by_id.values(), key=lambda run: (
        str(run.get("created_at") or ""), int(run.get("version_number") or 0), str(run.get("id"))
    ), reverse=True)
    for run in ordered_runs:
        section_ids = run.get("section_ids_snapshot") or [item.get("section_id") for item in run.get("section_snapshots") or []]
        if not section_ids and run.get("section_id"):
            section_ids = [run["section_id"]]
        for section_id in section_ids:
            if section_id:
                latest_run_by_section.setdefault(str(section_id), str(run["id"]))

    occupied: list[dict[str, Any]] = []
    for entry in entries:
        run = run_by_id.get(str(entry.get("timetable_run_id")))
        if not run or latest_run_by_section.get(str(entry.get("section_id"))) != str(run["id"]):
            continue
        resolved_branch = (_snapshot_branch(run, entry) if run else None) or live_branch_by_section.get(str(entry.get("section_id")))
        if not run or resolved_branch in (None, str(branch_id)):
            continue
        interval = _entry_interval(run, entry)
        if interval:
            snapshot = entry.get("entry_snapshot") if isinstance(entry.get("entry_snapshot"), dict) else {}
            assistant_ids = [str(item.get("faculty_id")) for item in snapshot.get("assistant_faculty", []) if isinstance(item, dict) and item.get("faculty_id")]
            faculty_ids = [str(entry["faculty_id"])] if entry.get("faculty_id") else []
            faculty_ids.extend(assistant_ids)
            occupied.append({
                **interval,
                "branch_id": resolved_branch,
                "faculty_id": str(entry["faculty_id"]) if entry.get("faculty_id") else None,
                "faculty_ids": sorted(set(faculty_ids)),
                "classroom_id": str(entry["classroom_id"]) if entry.get("classroom_id") else None,
                "run_id": str(run["id"]),
            })
    return occupied


def cross_branch_resource_conflicts(candidates: list[dict[str, Any]], occupied: list[dict[str, Any]]) -> list[tuple[dict[str, Any], dict[str, Any], str]]:
    conflicts: list[tuple[dict[str, Any], dict[str, Any], str]] = []
    for candidate in candidates:
        for saved in occupied:
            if not intervals_overlap(candidate, saved):
                continue
            candidate_faculty = set(candidate.get("faculty_ids") or ([candidate.get("faculty_id")] if candidate.get("faculty_id") else []))
            saved_faculty = set(saved.get("faculty_ids") or ([saved.get("faculty_id")] if saved.get("faculty_id") else []))
            if candidate_faculty & saved_faculty:
                conflicts.append((candidate, saved, "faculty"))
            if candidate.get("classroom_id") and candidate.get("classroom_id") == saved.get("classroom_id"):
                conflicts.append((candidate, saved, "classroom"))
    return conflicts
