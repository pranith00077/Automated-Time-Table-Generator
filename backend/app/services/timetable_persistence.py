"""Save and retrieve immutable, validated timetable versions."""

import logging
from collections import defaultdict
from typing import Any
from uuid import UUID

from fastapi import HTTPException
from supabase import Client

from app.schemas.timetable import (
    AssignedFaculty,
    GeneratedTeachingSlot,
    GeneratedTimetableEntry,
    SaveTimetableRequest,
    SavedTimetableResponse,
    SavedTimetableSection,
    SavedTimetableSummary,
    TimetableEditEntry,
    UpdateSavedTimetableRequest,
    ValidationIssue,
)
from app.services.timetable_generation import (
    _as_int,
    _clock,
    _collect_data,
    _input_fingerprint,
    _validate_generated_entries,
)
from app.services.timetable_validation import validate_timetable_inputs
from app.services.saved_conflicts import cross_branch_resource_conflicts, saved_cross_branch_occupancies
from app.services.time_intervals import intervals_overlap

logger = logging.getLogger(__name__)


def _supabase_error_detail(error: Exception) -> tuple[str, str]:
    """Preserve PostgREST/Postgres diagnostics instead of replacing them with a generic error."""
    code = str(getattr(error, "code", "") or "")
    message = str(getattr(error, "message", "") or "").strip()
    details = str(getattr(error, "details", "") or "").strip()
    hint = str(getattr(error, "hint", "") or "").strip()
    if not message:
        message = str(error).strip()
    diagnostic = " | ".join(part for part in (f"code {code}" if code else "", message, details, f"hint: {hint}" if hint else "") if part)
    return code, diagnostic or error.__class__.__name__


def _selected_subjects(data: dict[str, Any]) -> dict[str, list[dict[str, Any]]]:
    selected: dict[str, list[dict[str, Any]]] = {}
    for section in data["sections"]:
        section_id = str(section["id"])
        selected[section_id] = [
            subject for subject in data["subjects"]
            if subject.get("is_active") is True
            and str(subject.get("activity_type") or "normal").lower() == "normal"
            and str(subject.get("branch_id")) == str(section.get("branch_id"))
            and _as_int(subject.get("year_of_study"), -1) == _as_int(section.get("year_of_study"), -2)
            and _as_int(subject.get("semester_number"), -1) == _as_int(section.get("semester_number"), -2)
        ]
    return selected


def _teaching_slots(data: dict[str, Any]) -> dict[tuple[int, int], dict[str, Any]]:
    return {
        (_as_int(slot.get("day_of_week")), _as_int(slot.get("period_number"))): slot
        for slot in data["slots"]
        if slot.get("is_demo") is False
        and slot.get("is_break") is False
        and _as_int(slot.get("day_of_week")) > 0
        and _as_int(slot.get("period_number")) > 0
    }


def _slot_snapshot(slot: dict[str, Any]) -> dict[str, Any]:
    return {
        "day_of_week": _as_int(slot.get("day_of_week")),
        "slot_order": _as_int(slot.get("slot_order")) if slot.get("slot_order") is not None else None,
        "period_number": _as_int(slot.get("period_number")) if slot.get("period_number") is not None else None,
        "start_time": str(slot.get("start_time") or "")[:5],
        "end_time": str(slot.get("end_time") or "")[:5],
    }


def _period_model_version(run: dict[str, Any]) -> int:
    snapshots = (run.get("teaching_slots_snapshot") or []) + (run.get("break_slots_snapshot") or [])
    return 2 if snapshots and all(slot.get("slot_order") is not None for slot in snapshots) else 1


def _assert_no_saved_cross_branch_conflicts(client: Client, year_id: UUID, branch_id: UUID, entries: list[Any], ignore_run_id: UUID | None = None) -> None:
    occupied = saved_cross_branch_occupancies(client, year_id, branch_id, ignore_run_id)
    candidates = [{
        "day_of_week": entry.day_of_week,
        "start_time": entry.start_time,
        "end_time": entry.end_time,
        "faculty_id": str(entry.faculty_id) if entry.faculty_id else None,
        "faculty_ids": sorted({
            *([str(entry.faculty_id)] if entry.faculty_id else []),
            *(str(item.faculty_id) for item in entry.assistant_faculty),
        }),
        "classroom_id": str(entry.classroom_id) if entry.classroom_id else None,
    } for entry in entries]
    conflicts = cross_branch_resource_conflicts(candidates, occupied)
    if conflicts:
        _, saved, resource = conflicts[0]
        raise HTTPException(status_code=409, detail=f"This timetable overlaps a saved {saved.get('branch_id')} timetable for the same {resource} at an overlapping clock interval. Resolve the cross-branch conflict and retry.")


def save_timetable_run(client: Client, request: SaveTimetableRequest) -> SavedTimetableResponse:
    if len(set(request.section_ids)) != len(request.section_ids):
        raise HTTPException(status_code=422, detail="The selected section list contains duplicates.")

    data = _collect_data(client, request.section_ids, request.branch_id)
    section_ids = {str(section_id) for section_id in request.section_ids}
    sections_by_id = {str(row["id"]): row for row in data["sections"]}
    if set(sections_by_id) != section_ids:
        raise HTTPException(status_code=409, detail="One or more selected sections no longer exist. Run readiness again.")
    if {str(section.get("branch_id")) for section in data["sections"]} != {str(request.branch_id)}:
        raise HTTPException(status_code=422, detail="Every section in a saved timetable must belong to the requested branch.")
    if {str(section.get("academic_year_id")) for section in data["sections"]} != {str(request.academic_year_id)}:
        raise HTTPException(status_code=409, detail="The selected sections no longer belong to this academic year. Run readiness again.")

    fingerprint = _input_fingerprint(data, request.academic_year_id, request.section_ids)
    if fingerprint != request.input_fingerprint:
        raise HTTPException(status_code=409, detail="This preview is outdated because timetable inputs changed. Generate a new preview before saving.")

    current_readiness = validate_timetable_inputs(client, request.section_ids, request.branch_id)
    if not current_readiness.ready:
        raise HTTPException(status_code=409, detail="Current timetable data no longer passes readiness checks. Resolve the issues and regenerate the preview.")

    sections = {str(row["id"]): row for row in data["sections"]}
    selected_subjects = _selected_subjects(data)
    teaching_slots = _teaching_slots(data)
    violations = _validate_generated_entries(request.entries, data, sections, selected_subjects, teaching_slots)
    if violations:
        explanation = "; ".join(issue.message for issue in violations[:5])
        raise HTTPException(status_code=422, detail=f"This timetable failed final validation and cannot be saved. {explanation}")
    _assert_no_saved_cross_branch_conflicts(client, request.academic_year_id, request.branch_id, request.entries)

    academic_year = next((row for row in data["academic_years"] if str(row.get("id")) == str(request.academic_year_id)), None)
    if academic_year is None:
        raise HTTPException(status_code=409, detail="The selected academic year no longer exists.")
    branches_by_id = {str(row["id"]): row for row in data["branches"]}
    section_snapshots = []
    entries_payload = []
    for section_id, section in sections.items():
        branch = branches_by_id.get(str(section.get("branch_id")), {})
        section_snapshots.append({
            "section_id": section_id,
            "section_name": str(section.get("section_name") or ""),
            "branch_id": section.get("branch_id"),
            "branch_name": str(branch.get("name") or ""),
            "year_of_study": _as_int(section.get("year_of_study")),
            "semester_number": _as_int(section.get("semester_number")),
        })

    for entry in request.entries:
        section = sections[str(entry.section_id)]
        branch = branches_by_id.get(str(section.get("branch_id")), {})
        payload_entry = entry.model_dump(mode="json")
        payload_entry.update({
            "branch_id": str(section.get("branch_id")) if section.get("branch_id") else None,
            "branch_name": str(branch.get("name") or ""),
            "year_of_study": _as_int(section.get("year_of_study")),
            "semester_number": _as_int(section.get("semester_number")),
        })
        entries_payload.append(payload_entry)

    break_slots = [
        _slot_snapshot(slot) for slot in data["slots"]
        if slot.get("is_demo") is False and slot.get("is_break") is True and slot.get("is_enabled") is not False
    ]
    teaching_slot_snapshots = [
        _slot_snapshot(slot) for slot in data["slots"]
        if slot.get("is_demo") is False and slot.get("is_break") is False
    ]
    payload = {
        "save_request_id": str(request.save_request_id),
        "academic_year_id": str(request.academic_year_id),
        "academic_year_name_snapshot": str(academic_year.get("name") or ""),
        "input_fingerprint": fingerprint,
        "section_ids": sorted(section_ids),
        "section_snapshots": section_snapshots,
        "break_slots": break_slots,
        "teaching_slots": teaching_slot_snapshots,
        "entries": entries_payload,
    }

    stage = "atomic save RPC"
    try:
        rpc_result = client.rpc("save_timetable_run", {"payload": payload}).execute()
        returned = rpc_result.data
        if isinstance(returned, list):
            returned = returned[0] if returned else None
        if not returned:
            raise RuntimeError("save_timetable_run returned no timetable run ID.")
        run_id = str(returned)
        stage = "saved run reload"
        run_result = (
            client.table("timetable_runs")
            .select("id, academic_year_id, academic_year_name_snapshot, created_at, version_number, status, input_fingerprint, break_slots_snapshot")
            .eq("id", run_id)
            .maybe_single()
            .execute()
        )
        run = run_result.data
        if not run:
            raise HTTPException(status_code=503, detail="Timetable was saved but its saved version could not be reloaded.")
    except HTTPException:
        raise
    except Exception as error:
        code, diagnostic = _supabase_error_detail(error)
        logger.exception("Timetable save failed during %s (Supabase code %s): %s", stage, code or "unknown", diagnostic)
        if code == "42501" or "42501" in str(error):
            raise HTTPException(status_code=403, detail=f"Supabase denied the timetable {stage}: {diagnostic}") from None
        if stage == "saved run reload":
            raise HTTPException(status_code=503, detail=f"The timetable save RPC returned run {run_id}, but reloading its saved record failed: {diagnostic}") from None
        raise HTTPException(status_code=503, detail=f"Supabase timetable save failed during {stage}: {diagnostic}") from None

    saved_sections = [SavedTimetableSection(**snapshot) for snapshot in section_snapshots]
    return SavedTimetableResponse(
        id=UUID(str(run["id"])),
        academic_year_id=UUID(str(run["academic_year_id"])) if run.get("academic_year_id") else None,
        academic_year_name=str(run.get("academic_year_name_snapshot") or ""),
        created_at=str(run.get("created_at") or ""),
        version_number=_as_int(run.get("version_number")),
        status=str(run.get("status") or "saved"),
        sections=saved_sections,
        input_fingerprint=str(run.get("input_fingerprint") or fingerprint),
        entries=request.entries,
        teaching_slots=[GeneratedTeachingSlot(**slot) for slot in teaching_slot_snapshots],
        break_slots=[GeneratedTeachingSlot(**slot) for slot in break_slots],
        period_model_version=_period_model_version({
            "teaching_slots_snapshot": teaching_slot_snapshots,
            "break_slots_snapshot": break_slots,
        }),
    )


def _saved_run_and_entries(client: Client, run_id: UUID) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    try:
        run_result = client.table("timetable_runs").select("*").eq("id", str(run_id)).maybe_single().execute()
        run = run_result.data
        if not run or not run.get("save_request_id"):
            raise HTTPException(status_code=404, detail="Saved timetable was not found.")
        entries_result = (
            client.table("timetable_entries")
            .select("*")
            .eq("timetable_run_id", str(run_id))
            .order("day_of_week")
            .order("start_period")
            .execute()
        )
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=503, detail="Saved timetable could not be loaded. Check administrator RLS access.") from None
    return run, entries_result.data or []


def _run_section_ids(run: dict[str, Any]) -> list[UUID]:
    stored = run.get("section_ids_snapshot") or []
    if not stored:
        stored = [item.get("section_id") for item in (run.get("section_snapshots") or []) if item.get("section_id")]
    try:
        section_ids = list(dict.fromkeys(UUID(str(value)) for value in stored))
    except (TypeError, ValueError):
        section_ids = []
    if not section_ids:
        raise HTTPException(status_code=409, detail="This saved timetable has no valid stored section scope and cannot be edited.")
    return section_ids


def _assert_saved_run_branch(client: Client, run: dict[str, Any], entries: list[dict[str, Any]], branch_id: UUID) -> list[UUID]:
    section_ids = _run_section_ids(run)
    snapshots = run.get("section_snapshots") or []
    branches_by_section = {str(item.get("section_id")): str(item.get("branch_id")) for item in snapshots if item.get("section_id") and item.get("branch_id")}
    for entry in entries:
        item = entry.get("entry_snapshot") if isinstance(entry.get("entry_snapshot"), dict) else {}
        section_id = item.get("section_id") or entry.get("section_id_snapshot") or entry.get("section_id")
        entry_branch = item.get("branch_id") or entry.get("branch_id_snapshot") or entry.get("branch_id")
        if section_id and entry_branch:
            existing = branches_by_section.get(str(section_id))
            if existing and existing != str(entry_branch):
                raise HTTPException(status_code=409, detail="Saved timetable snapshots disagree about section branch ownership and cannot be opened or edited safely.")
            branches_by_section[str(section_id)] = str(entry_branch)
    snapshot_branches = set(branches_by_section.values())
    if len(snapshot_branches) > 1:
        raise HTTPException(status_code=409, detail="This legacy saved timetable contains sections from multiple branches and cannot be opened or edited in a branch-specific view.")
    snapshotted_ids = set(branches_by_section)
    if len(snapshot_branches) == 1 and snapshotted_ids == {str(value) for value in section_ids}:
        if snapshot_branches != {str(branch_id)}:
            raise HTTPException(status_code=404, detail="Saved timetable was not found in the selected branch.")
        return section_ids
    # Legacy snapshots without branch IDs are resolved against current section ownership.
    rows = _rows_for_section_ids(client, section_ids)
    branch_ids = {str(row.get("branch_id")) for row in rows}
    if len(rows) != len(section_ids) or len(branch_ids) > 1:
        raise HTTPException(status_code=409, detail="This legacy saved timetable has ambiguous or mixed branch ownership and cannot be opened or edited safely.")
    if branch_ids != {str(branch_id)}:
        raise HTTPException(status_code=404, detail="Saved timetable was not found in the selected branch.")
    return section_ids


def _rows_for_section_ids(client: Client, section_ids: list[UUID]) -> list[dict[str, Any]]:
    try:
        return client.table("class_sections").select("id, branch_id").in_("id", [str(value) for value in section_ids]).execute().data or []
    except Exception:
        raise HTTPException(status_code=503, detail="Could not verify saved timetable branch ownership.") from None


def get_saved_timetable_edit_options(client: Client, run_id: UUID, branch_id: UUID) -> dict[str, Any]:
    run, existing_entries = _saved_run_and_entries(client, run_id)
    section_ids = _assert_saved_run_branch(client, run, existing_entries, branch_id)
    data = _collect_data(client, section_ids, branch_id)
    current_slots = [slot for slot in data["slots"] if slot.get("is_demo") is False]
    slot_by_id = {str(slot.get("id")): slot for slot in current_slots}
    current_by_time: dict[tuple[int, str, str], list[dict[str, Any]]] = defaultdict(list)
    for slot in current_slots:
        if slot.get("is_break") is False and slot.get("period_number") is not None:
            current_by_time[(_as_int(slot.get("day_of_week")), _clock(slot.get("start_time")), _clock(slot.get("end_time")))].append(slot)
    legacy_period_model = _period_model_version(run) == 1
    old_teaching_by_key = {
        (_as_int(slot.get("day_of_week")), _as_int(slot.get("period_number"))): slot
        for slot in (run.get("teaching_slots_snapshot") or [])
    }
    editable_entries = []
    for row in existing_entries:
        entry = _saved_entry(row)
        if legacy_period_model:
            if entry.section_activity_assignment_id:
                activity = next((item for item in data["section_activities"] if str(item.get("id")) == str(entry.section_activity_assignment_id)), None)
                current = slot_by_id.get(str(activity.get("time_slot_id"))) if activity else None
                if not current or current.get("is_break") is not False:
                    raise HTTPException(status_code=409, detail="A historical fixed activity no longer maps to a current teaching slot. This saved version can be viewed but not safely edited.")
                entry = entry.model_copy(update={"day_of_week": _as_int(current.get("day_of_week")), "period_number": _as_int(current.get("period_number"))})
            else:
                mapped = []
                for offset in range(entry.period_count):
                    old_slot = old_teaching_by_key.get((entry.day_of_week, entry.period_number + offset))
                    if not old_slot:
                        raise HTTPException(status_code=409, detail="A historical timetable entry is missing its saved slot snapshot. This saved version can be viewed but not safely edited.")
                    matches = current_by_time.get((entry.day_of_week, _clock(old_slot.get("start_time")), _clock(old_slot.get("end_time"))), [])
                    if len(matches) != 1:
                        raise HTTPException(status_code=409, detail="A historical timetable entry does not map uniquely to the current schedule by its saved times. This saved version can be viewed but not safely edited.")
                    mapped.append(matches[0])
                first_period = _as_int(mapped[0].get("period_number"))
                if any(_as_int(slot.get("period_number")) != first_period + offset for offset, slot in enumerate(mapped)):
                    raise HTTPException(status_code=409, detail="A historical consecutive entry no longer maps to consecutive teaching periods. This saved version can be viewed but not safely edited.")
                entry = entry.model_copy(update={"period_number": first_period})
        editable_entries.append(entry.model_dump(mode="json"))
    sections = {str(row["id"]): row for row in data["sections"]}
    if set(sections) != {str(section_id) for section_id in section_ids}:
        raise HTTPException(status_code=409, detail="One or more saved sections are no longer available to this administrator.")

    subjects = []
    for section_id, section in sections.items():
        subjects.extend({
            "section_id": section_id,
            "id": str(subject["id"]),
            "subject_code": str(subject.get("subject_code") or ""),
            "subject_name": str(subject.get("subject_name") or ""),
            "abbreviation": str(subject.get("abbreviation") or ""),
            "subject_type": str(subject.get("subject_type") or "").lower(),
            "periods_per_week": _as_int(subject.get("periods_per_week")),
            "consecutive_periods": _as_int(subject.get("consecutive_periods"), 1),
            "classroom_id": str(subject["classroom_id"]) if subject.get("classroom_id") else None,
        } for subject in data["subjects"]
          if subject.get("is_active") is True
          and str(subject.get("activity_type") or "normal").lower() == "normal"
          and str(subject.get("branch_id")) == str(section.get("branch_id"))
          and _as_int(subject.get("year_of_study"), -1) == _as_int(section.get("year_of_study"), -2)
          and _as_int(subject.get("semester_number"), -1) == _as_int(section.get("semester_number"), -2))

    active_faculty_ids = {str(row["id"]) for row in data["faculty"] if row.get("is_active") is True}
    subject_ids = {row["id"] for row in subjects}
    faculty_subjects = [
        {"faculty_id": str(item["faculty_id"]), "subject_id": str(item["subject_id"])}
        for item in data["assignments"]
        if str(item.get("faculty_id")) in active_faculty_ids and str(item.get("subject_id")) in subject_ids
    ]
    faculty_names = {str(row["id"]): str(row.get("full_name") or "") for row in data["faculty"]}
    lab_faculty_assignments = [{
        "section_id": row["section_id"],
        "subject_id": row["subject_id"],
        "primary_faculty_id": row["primary_faculty_id"],
        "primary_faculty_name": faculty_names.get(row["primary_faculty_id"], ""),
        "assistant_faculty": [{"faculty_id": faculty_id, "faculty_name": faculty_names.get(faculty_id, "")} for faculty_id in row["assistant_faculty_ids"]],
    } for row in data.get("lab_assignments", []) if row["section_id"] in sections and row["subject_id"] in subject_ids]
    return {
        "entries": editable_entries,
        "sections": [{
            "id": str(section_id),
            "section_name": str(section.get("section_name") or ""),
            "student_count": _as_int(section.get("student_count")),
            "fixed_classroom_id": str(section["fixed_classroom_id"]) if section.get("fixed_classroom_id") else None,
        } for section_id, section in sections.items()],
        "subjects": subjects,
        "faculty": [{
            "id": str(row["id"]),
            "full_name": str(row.get("full_name") or ""),
            "max_weekly_periods": row.get("max_weekly_periods"),
        } for row in data["faculty"] if row.get("is_active") is True],
        "faculty_subjects": faculty_subjects,
        "lab_faculty_assignments": lab_faculty_assignments,
        "classrooms": [{
            "id": str(row["id"]),
            "room_code": str(row.get("room_code") or ""),
            "room_name": str(row.get("room_name") or ""),
            "room_type": str(row.get("room_type") or "").lower(),
            "capacity": _as_int(row.get("capacity")),
        } for row in data["classrooms"] if row.get("is_active") is True],
        "teaching_slots": [_slot_snapshot(slot) for slot in data["slots"] if slot.get("is_demo") is False and slot.get("is_break") is False],
        "break_slots": [_slot_snapshot(slot) for slot in data["slots"] if slot.get("is_demo") is False and slot.get("is_break") is True and slot.get("is_enabled") is not False],
    }


def _canonicalize_edit_entries(
    request_entries: list[TimetableEditEntry],
    existing_entries: list[dict[str, Any]],
    data: dict[str, Any],
    sections: dict[str, dict[str, Any]],
    selected_subjects: dict[str, list[dict[str, Any]]],
) -> list[GeneratedTimetableEntry]:
    section_ids = set(sections)
    by_subject = {
        (section_id, str(subject["id"])): subject
        for section_id, rows in selected_subjects.items()
        for subject in rows
    }
    faculty_by_id = {str(row["id"]): row for row in data["faculty"] if row.get("is_active") is True}
    lab_assignments_by_offering = {
        (str(row.get("section_id")), str(row.get("subject_id"))): row
        for row in data.get("lab_assignments", [])
    }
    rooms_by_id = {str(row["id"]): row for row in data["classrooms"] if row.get("is_active") is True}
    slots = {
        (_as_int(slot.get("day_of_week")), _as_int(slot.get("period_number"))): slot
        for slot in data["slots"]
        if slot.get("is_demo") is False and slot.get("is_break") is False
    }
    slots_by_id = {str(slot.get("id")): slot for slot in data["slots"] if slot.get("id") is not None}
    current_fixed: dict[str, tuple[str, int, int, str, str | None, str | None]] = {}
    for assignment in data["section_activities"]:
        slot = slots_by_id.get(str(assignment.get("time_slot_id")))
        section_id = str(assignment.get("section_id"))
        if slot and section_id in section_ids:
            current_fixed[str(assignment["id"])] = (
                section_id,
                _as_int(slot.get("day_of_week")),
                _as_int(slot.get("period_number")),
                str(assignment.get("activity_type") or "").lower(),
                str(assignment.get("custom_activity_id")) if assignment.get("custom_activity_id") else None,
                str(assignment.get("custom_activity_name")) if assignment.get("custom_activity_name") is not None else None,
            )

    saved_entries = [_saved_entry(row) for row in existing_entries]
    saved_fixed_entries = [entry for entry in saved_entries if entry.section_activity_assignment_id]
    if any(entry.activity_type != "normal" and not entry.section_activity_assignment_id for entry in saved_entries):
        raise HTTPException(status_code=409, detail="A saved fixed activity has no assignment ID; this timetable cannot be safely edited.")
    saved_fixed_ids = [str(entry.section_activity_assignment_id) for entry in saved_fixed_entries]
    if len(saved_fixed_ids) != len(set(saved_fixed_ids)) or set(saved_fixed_ids) != set(current_fixed):
        raise HTTPException(status_code=409, detail="Fixed section activities changed since this timetable was saved. Refresh or regenerate before editing.")
    for saved_entry in saved_fixed_entries:
        expected = current_fixed[str(saved_entry.section_activity_assignment_id)]
        expected_custom_id = UUID(expected[4]) if expected[4] else None
        if saved_entry.custom_activity_id != expected_custom_id or saved_entry.custom_activity_name != expected[5]:
            raise HTTPException(status_code=409, detail="A custom section activity changed since this timetable was saved. Refresh or regenerate before editing.")

    submitted_fixed_ids = [str(entry.section_activity_assignment_id) for entry in request_entries if entry.section_activity_assignment_id]
    if len(submitted_fixed_ids) != len(set(submitted_fixed_ids)) or set(submitted_fixed_ids) != set(saved_fixed_ids):
        raise HTTPException(status_code=422, detail="Fixed activities cannot be removed, duplicated, or replaced while editing.")

    generated: list[GeneratedTimetableEntry] = []
    for entry in request_entries:
        section_id = str(entry.section_id)
        section = sections.get(section_id)
        if section is None:
            raise HTTPException(status_code=422, detail="An edited entry references a section outside this saved timetable.")
        branch = next((row for row in data["branches"] if str(row.get("id")) == str(section.get("branch_id"))), {})

        if entry.section_activity_assignment_id:
            assignment_id = str(entry.section_activity_assignment_id)
            expected = current_fixed.get(assignment_id)
            if expected is None:
                raise HTTPException(status_code=422, detail="A fixed activity assignment is no longer current.")
            expected_section, expected_day, expected_period, activity_type, custom_activity_id, custom_activity_name = expected
            if (section_id, entry.day_of_week, entry.period_number, entry.period_count) != (expected_section, expected_day, expected_period, 1):
                raise HTTPException(status_code=422, detail="Library, No Class, and Seminar assignments cannot be moved or resized in the saved timetable editor.")
            generated.append(GeneratedTimetableEntry(
                section_id=entry.section_id,
                section_name=str(section.get("section_name") or ""),
                section_activity_assignment_id=entry.section_activity_assignment_id,
                custom_activity_id=UUID(custom_activity_id) if custom_activity_id else None,
                custom_activity_name=custom_activity_name,
                subject_name=custom_activity_name or {"library": "Library", "no_class": "No Class", "seminar": "Seminar"}.get(activity_type, "Section activity"),
                activity_type=activity_type,
                day_of_week=expected_day,
                period_number=expected_period,
                period_count=1,
                start_time=_clock(slots.get((expected_day, expected_period), {}).get("start_time")),
                end_time=_clock(slots.get((expected_day, expected_period), {}).get("end_time")),
            ))
            if entry.subject_id or entry.faculty_id or entry.classroom_id:
                raise HTTPException(status_code=422, detail="Fixed activities must retain null subject, faculty, and classroom IDs.")
            continue

        if entry.subject_id is None:
            raise HTTPException(status_code=422, detail="Every normal timetable entry must have a subject.")
        subject = by_subject.get((section_id, str(entry.subject_id)))
        if subject is None:
            raise HTTPException(status_code=422, detail="An edited entry references a subject outside this section's current offering.")
        is_lab = str(subject.get("subject_type") or "").lower() == "lab"
        lab_assignment = lab_assignments_by_offering.get((section_id, str(entry.subject_id))) if is_lab else None
        if is_lab and not lab_assignment:
            raise HTTPException(status_code=409, detail="A laboratory subject is missing its current primary and assistant faculty assignment.")
        assigned_primary_id = str(lab_assignment.get("primary_faculty_id")) if lab_assignment else None
        primary_faculty = faculty_by_id.get(assigned_primary_id) if assigned_primary_id else faculty_by_id.get(str(entry.faculty_id)) if entry.faculty_id else None
        assistant_faculty = [
            AssignedFaculty(faculty_id=UUID(faculty_id), faculty_name=str(faculty_by_id[faculty_id].get("full_name") or ""))
            for faculty_id in (lab_assignment or {}).get("assistant_faculty_ids", [])
            if faculty_id in faculty_by_id
        ]
        faculty = faculty_by_id.get(str(entry.faculty_id)) if entry.faculty_id else None
        room = rooms_by_id.get(str(entry.classroom_id)) if entry.classroom_id else None
        first_slot = slots.get((entry.day_of_week, entry.period_number))
        last_slot = slots.get((entry.day_of_week, entry.period_number + entry.period_count - 1))
        generated.append(GeneratedTimetableEntry(
            section_id=entry.section_id,
            section_name=str(section.get("section_name") or ""),
            subject_id=entry.subject_id,
            subject_code=str((subject or {}).get("subject_code") or ""),
            subject_name=str((subject or {}).get("subject_name") or "Unknown subject"),
            subject_type=str((subject or {}).get("subject_type") or "theory").lower(),
            activity_type="normal",
            faculty_id=UUID(assigned_primary_id) if assigned_primary_id else entry.faculty_id,
            faculty_name=str(primary_faculty.get("full_name") or "") if primary_faculty else (str(faculty.get("full_name") or "") if faculty else None),
            assistant_faculty=assistant_faculty,
            classroom_id=entry.classroom_id,
            room_code=str(room.get("room_code") or "") if room else None,
            room_name=str(room.get("room_name") or "") if room else None,
            day_of_week=entry.day_of_week,
            period_number=entry.period_number,
            period_count=entry.period_count,
            start_time=_clock((first_slot or {}).get("start_time")),
            end_time=_clock((last_slot or {}).get("end_time")),
        ))
    return generated


def update_saved_timetable_run(
    client: Client,
    run_id: UUID,
    request: UpdateSavedTimetableRequest,
) -> SavedTimetableResponse:
    run, existing_rows = _saved_run_and_entries(client, run_id)
    section_ids = _assert_saved_run_branch(client, run, existing_rows, request.branch_id)
    data = _collect_data(client, section_ids, request.branch_id)
    sections = {str(row["id"]): row for row in data["sections"]}
    if set(sections) != {str(section_id) for section_id in section_ids}:
        raise HTTPException(status_code=409, detail="One or more sections in this saved timetable are no longer available.")
    academic_year_id = UUID(str(run["academic_year_id"]))
    if any(str(section.get("academic_year_id")) != str(academic_year_id) for section in sections.values()):
        raise HTTPException(status_code=409, detail="The saved timetable sections no longer belong to its stored academic year.")

    readiness = validate_timetable_inputs(client, section_ids, request.branch_id)
    if not readiness.ready:
        explanation = "; ".join(issue.message for issue in readiness.errors[:5])
        raise HTTPException(status_code=409, detail=f"Current timetable data does not pass readiness checks. {explanation}")

    selected_subjects = _selected_subjects(data)
    entries = _canonicalize_edit_entries(request.entries, existing_rows, data, sections, selected_subjects)
    teaching_slots = _teaching_slots(data)
    violations = _validate_generated_entries(entries, data, sections, selected_subjects, teaching_slots)
    if violations:
        explanation = "; ".join(issue.message for issue in violations[:8])
        raise HTTPException(status_code=422, detail=f"The edited timetable failed validation. {explanation}")
    _assert_no_saved_cross_branch_conflicts(client, academic_year_id, request.branch_id, entries, run_id)

    year = next((row for row in data["academic_years"] if str(row.get("id")) == str(academic_year_id)), None)
    if year is None:
        raise HTTPException(status_code=409, detail="The saved timetable academic year is no longer available.")
    branches = {str(row["id"]): row for row in data["branches"]}
    section_snapshots = [{
        "section_id": section_id,
        "section_name": str(section.get("section_name") or ""),
        "branch_id": section.get("branch_id"),
        "branch_name": str(branches.get(str(section.get("branch_id")), {}).get("name") or ""),
        "year_of_study": _as_int(section.get("year_of_study")),
        "semester_number": _as_int(section.get("semester_number")),
    } for section_id, section in sections.items()]
    entries_payload = []
    for entry in entries:
        section = sections[str(entry.section_id)]
        payload_entry = entry.model_dump(mode="json")
        payload_entry.update({
            "branch_id": str(section.get("branch_id")) if section.get("branch_id") else None,
            "branch_name": str(branches.get(str(section.get("branch_id")), {}).get("name") or ""),
            "year_of_study": _as_int(section.get("year_of_study")),
            "semester_number": _as_int(section.get("semester_number")),
        })
        entries_payload.append(payload_entry)

    break_slots = [_slot_snapshot(slot) for slot in data["slots"] if slot.get("is_demo") is False and slot.get("is_break") is True and slot.get("is_enabled") is not False]
    teaching_slot_snapshots = [_slot_snapshot(slot) for slot in data["slots"] if slot.get("is_demo") is False and slot.get("is_break") is False]
    fingerprint = _input_fingerprint(data, academic_year_id, section_ids)
    payload = {
        "section_ids": sorted(str(section_id) for section_id in section_ids),
        "section_snapshots": section_snapshots,
        "academic_year_name_snapshot": str(year.get("name") or ""),
        "input_fingerprint": fingerprint,
        "teaching_slots": teaching_slot_snapshots,
        "break_slots": break_slots,
        "entries": entries_payload,
    }
    try:
        result = client.rpc("update_saved_timetable_run", {"p_run_id": str(run_id), "payload": payload}).execute()
        returned = result.data[0] if isinstance(result.data, list) and result.data else result.data
        if str(returned) != str(run_id):
            raise RuntimeError(f"update_saved_timetable_run returned unexpected run ID {returned!r}.")
    except Exception as error:
        code, diagnostic = _supabase_error_detail(error)
        logger.exception("Saved timetable update failed for %s (Supabase code %s): %s", run_id, code or "unknown", diagnostic)
        if code == "42501" or "42501" in str(error):
            raise HTTPException(status_code=403, detail=f"Supabase denied the saved timetable update: {diagnostic}") from None
        raise HTTPException(status_code=503, detail=f"Supabase could not update the saved timetable: {diagnostic}") from None
    return get_saved_timetable(client, run_id, request.branch_id)


def delete_saved_timetable_run(client: Client, run_id: UUID) -> None:
    """Atomically remove a saved timetable version and all of its entries."""
    try:
        client.rpc("delete_saved_timetable_run", {"p_run_id": str(run_id)}).execute()
    except Exception as error:
        message = str(error).lower()
        if "p0002" in message or "not found" in message:
            raise HTTPException(status_code=404, detail="Saved timetable version was not found.") from None
        if "42501" in message or "administrator access" in message:
            raise HTTPException(status_code=403, detail="Administrator access is required to delete a saved timetable.") from None
        raise HTTPException(status_code=503, detail="Saved timetable could not be deleted. Please try again.") from None


def _saved_entry(row: dict[str, Any]) -> GeneratedTimetableEntry:
    snapshot_data = row.get("entry_snapshot")
    snapshot_data = snapshot_data if isinstance(snapshot_data, dict) else {}

    def snapshot(name: str, fallback: str | None = None) -> Any:
        if snapshot_data.get(name) is not None:
            return snapshot_data[name]
        value = row.get(f"{name}_snapshot")
        return value if value is not None else row.get(fallback or name)

    return GeneratedTimetableEntry(
        section_id=UUID(str(snapshot("section_id"))),
        section_name=str(snapshot("section_name") or ""),
        section_activity_assignment_id=UUID(str(snapshot("section_activity_assignment_id"))) if snapshot("section_activity_assignment_id") else None,
        custom_activity_id=UUID(str(snapshot("custom_activity_id"))) if snapshot("custom_activity_id") else None,
        custom_activity_name=snapshot("custom_activity_name"),
        subject_id=UUID(str(snapshot("subject_id"))) if snapshot("subject_id") else None,
        subject_code=str(snapshot("subject_code") or ""),
        subject_name=str(snapshot("subject_name") or ""),
        subject_type=snapshot("subject_type"),
        activity_type=str(snapshot("activity_type") or "normal"),
        faculty_id=UUID(str(snapshot("faculty_id"))) if snapshot("faculty_id") else None,
        faculty_name=snapshot("faculty_name"),
        assistant_faculty=[
            AssignedFaculty(faculty_id=UUID(str(item["faculty_id"])), faculty_name=str(item.get("faculty_name") or ""))
            for item in (snapshot_data.get("assistant_faculty") or [])
            if isinstance(item, dict) and item.get("faculty_id")
        ],
        classroom_id=UUID(str(snapshot("classroom_id"))) if snapshot("classroom_id") else None,
        room_code=snapshot("room_code"),
        room_name=snapshot("room_name"),
        day_of_week=_as_int(row.get("day_of_week")),
        period_number=_as_int(row.get("start_period", row.get("period_number"))),
        period_count=max(1, _as_int(row.get("duration_periods", row.get("period_count")), 1)),
        start_time=str(snapshot("start_time") or "")[:5],
        end_time=str(snapshot("end_time") or "")[:5],
    )


def _sections_from_snapshots(run: dict[str, Any], entries: list[dict[str, Any]]) -> list[SavedTimetableSection]:
    snapshots = run.get("section_snapshots") or []
    if snapshots:
        return [SavedTimetableSection(**snapshot) for snapshot in snapshots]
    sections: dict[str, SavedTimetableSection] = {}
    for entry in entries:
        item_snapshot = entry.get("entry_snapshot") if isinstance(entry.get("entry_snapshot"), dict) else {}
        section_id = item_snapshot.get("section_id") or entry.get("section_id_snapshot") or entry.get("section_id")
        if not section_id:
            continue
        sections[str(section_id)] = SavedTimetableSection(
            section_id=UUID(str(section_id)),
            section_name=str(item_snapshot.get("section_name") or entry.get("section_name_snapshot") or entry.get("section_name") or ""),
            branch_id=UUID(str(item_snapshot.get("branch_id") or entry.get("branch_id_snapshot") or entry.get("branch_id"))) if (item_snapshot.get("branch_id") or entry.get("branch_id_snapshot") or entry.get("branch_id")) else None,
            branch_name=str(item_snapshot.get("branch_name") or entry.get("branch_name_snapshot") or entry.get("branch_name") or ""),
            year_of_study=_as_int(item_snapshot.get("year_of_study", entry.get("year_of_study_snapshot", entry.get("year_of_study")))),
            semester_number=_as_int(item_snapshot.get("semester_number", entry.get("semester_number_snapshot", entry.get("semester_number")))),
        )
    return list(sections.values())


def _snapshot_branch_ids(run: dict[str, Any], entries: list[dict[str, Any]]) -> set[str]:
    branch_ids = {str(item.get("branch_id")) for item in (run.get("section_snapshots") or []) if item.get("branch_id")}
    for entry in entries:
        snapshot = entry.get("entry_snapshot") if isinstance(entry.get("entry_snapshot"), dict) else {}
        branch_id = snapshot.get("branch_id") or entry.get("branch_id_snapshot") or entry.get("branch_id")
        if branch_id:
            branch_ids.add(str(branch_id))
    return branch_ids


def list_saved_timetables(client: Client, branch_id: UUID) -> list[SavedTimetableSummary]:
    try:
        runs_result = client.table("timetable_runs").select("*").order("created_at", desc=True).execute()
        runs = [run for run in (runs_result.data or []) if run.get("save_request_id")]
        if not runs:
            return []
        run_ids = [str(run["id"]) for run in runs]
        entries_result = client.table("timetable_entries").select("*").in_("timetable_run_id", run_ids).execute()
    except Exception:
        raise HTTPException(status_code=503, detail="Saved timetables could not be loaded. Check administrator RLS access.") from None

    entries_by_run: dict[str, list[dict[str, Any]]] = {}
    for entry in entries_result.data or []:
        entries_by_run.setdefault(str(entry.get("timetable_run_id")), []).append(entry)
    summaries = []
    for run in runs:
        run_entries = entries_by_run.get(str(run["id"]), [])
        sections = _sections_from_snapshots(run, run_entries)
        snapshot_branches = _snapshot_branch_ids(run, run_entries)
        if len(snapshot_branches) > 1:
            continue
        unresolved_ids = [section.section_id for section in sections if section.branch_id is None]
        if unresolved_ids:
            live_rows = _rows_for_section_ids(client, unresolved_ids)
            live_branch_by_id = {str(row["id"]): row.get("branch_id") for row in live_rows}
            sections = [section.model_copy(update={"branch_id": UUID(str(live_branch_by_id[str(section.section_id)]))}) if section.branch_id is None and live_branch_by_id.get(str(section.section_id)) else section for section in sections]
        run_branch_ids = {str(section.branch_id) for section in sections if section.branch_id is not None}
        # A mixed legacy run has no branch owner. Keep it out of every branch list.
        if len(run_branch_ids) != 1 or run_branch_ids != {str(branch_id)}:
            continue
        summaries.append(SavedTimetableSummary(
            id=UUID(str(run["id"])),
            academic_year_id=UUID(str(run["academic_year_id"])) if run.get("academic_year_id") else None,
            academic_year_name=str(run.get("academic_year_name_snapshot") or run.get("academic_year_name") or ""),
            created_at=str(run.get("created_at") or run.get("generated_at") or ""),
            version_number=_as_int(run.get("version_number"), 1),
            status=str(run.get("status") or "saved"),
            sections=sections,
        ))
    return summaries


def get_saved_timetable(client: Client, run_id: UUID, branch_id: UUID) -> SavedTimetableResponse:
    try:
        run_result = client.table("timetable_runs").select("*").eq("id", str(run_id)).maybe_single().execute()
        run = run_result.data
        if not run or not run.get("save_request_id"):
            raise HTTPException(status_code=404, detail="Saved timetable version was not found.")
        entries_result = client.table("timetable_entries").select("*").eq("timetable_run_id", str(run_id)).order("day_of_week").order("start_period").execute()
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=503, detail="Saved timetable could not be loaded. Check administrator RLS access.") from None

    entries = [_saved_entry(row) for row in (entries_result.data or [])]
    _assert_saved_run_branch(client, run, entries_result.data or [], branch_id)
    try:
        breaks = run.get("break_slots_snapshot") or []
        return SavedTimetableResponse(
            id=UUID(str(run["id"])),
            academic_year_id=UUID(str(run["academic_year_id"])) if run.get("academic_year_id") else None,
            academic_year_name=str(run.get("academic_year_name_snapshot") or run.get("academic_year_name") or ""),
            created_at=str(run.get("created_at") or run.get("generated_at") or ""),
            version_number=_as_int(run.get("version_number"), 1),
            status=str(run.get("status") or "saved"),
            sections=_sections_from_snapshots(run, entries_result.data or []),
            input_fingerprint=str(run.get("input_fingerprint") or ""),
            entries=entries,
            teaching_slots=[GeneratedTeachingSlot(**slot) for slot in (run.get("teaching_slots_snapshot") or [])],
            break_slots=[GeneratedTeachingSlot(**slot) for slot in breaks],
            period_model_version=_period_model_version(run),
        )
    except Exception:
        raise HTTPException(status_code=500, detail="Saved timetable contains incomplete or invalid snapshot data.") from None


def build_faculty_timetable(year_id: str, faculty_id: str, runs: list[dict[str, Any]], entries: list[dict[str, Any]], faculty: list[dict[str, Any]], academic_years: list[dict[str, Any]], branch_id: str | None = None, semester_number: int | None = None, year_of_study: int | None = None) -> dict[str, Any]:
    """Build a faculty view from saved snapshots, taking the newest saved version per section."""
    years = [{"id": str(row["id"]), "name": str(row.get("name") or ""), "is_active": row.get("is_active") is True} for row in academic_years]
    members = [{"id": str(row["id"]), "full_name": str(row.get("full_name") or ""), "is_active": row.get("is_active") is True} for row in faculty if row.get("is_active") is True]
    year = next((row for row in years if row["id"] == str(year_id)), None)
    if not year:
        raise HTTPException(status_code=404, detail="Academic year was not found.")
    member = next((row for row in members if row["id"] == str(faculty_id)), None)
    if not member:
        raise HTTPException(status_code=404, detail="Active faculty member was not found.")

    saved_runs = [run for run in runs if run.get("save_request_id") and str(run.get("academic_year_id")) == str(year_id)]
    saved_runs.sort(key=lambda run: (str(run.get("created_at") or ""), _as_int(run.get("version_number")), str(run.get("id"))), reverse=True)
    by_id = {str(run["id"]): run for run in saved_runs}
    # A saved run may cover several sections, and later runs may replace only some.
    selected_run_for_section: dict[str, dict[str, Any]] = {}
    branch_by_section: dict[str, str] = {}
    semester_by_run_section: dict[tuple[str, str], int] = {}
    year_of_study_by_run_section: dict[tuple[str, str], int] = {}
    for run in saved_runs:
        stored = run.get("section_ids_snapshot") or [s.get("section_id") for s in (run.get("section_snapshots") or [])]
        if not stored and run.get("section_id"):
            stored = [run["section_id"]]
        for snapshot in run.get("section_snapshots") or []:
            if snapshot.get("section_id") and snapshot.get("branch_id"):
                branch_by_section[str(snapshot["section_id"])] = str(snapshot["branch_id"])
            if snapshot.get("section_id") and snapshot.get("semester_number") in (1, 2):
                semester_by_run_section[(str(run.get("id")), str(snapshot["section_id"]))] = int(snapshot["semester_number"])
            if snapshot.get("section_id") and snapshot.get("year_of_study") in (1, 2, 3, 4):
                year_of_study_by_run_section[(str(run.get("id")), str(snapshot["section_id"]))] = int(snapshot["year_of_study"])
        for row in entries:
            if str(row.get("timetable_run_id")) == str(run.get("id")):
                snapshot = row.get("entry_snapshot") if isinstance(row.get("entry_snapshot"), dict) else {}
                section_value = snapshot.get("section_id") or row.get("section_id_snapshot") or row.get("section_id")
                branch_value = snapshot.get("branch_id") or row.get("branch_id_snapshot") or row.get("branch_id")
                if section_value and branch_value:
                    branch_by_section[str(section_value)] = str(branch_value)
                entry_semester = snapshot.get("semester_number")
                if entry_semester in (1, 2) and section_value:
                    semester_by_run_section.setdefault((str(run.get("id")), str(section_value)), int(entry_semester))
                entry_year = snapshot.get("year_of_study")
                if entry_year in (1, 2, 3, 4) and section_value:
                    year_of_study_by_run_section.setdefault((str(run.get("id")), str(section_value)), int(entry_year))
        for section_id in stored:
            if branch_id is not None and branch_by_section.get(str(section_id)) != str(branch_id):
                continue
            if semester_number is not None and semester_by_run_section.get((str(run.get("id")), str(section_id))) != semester_number:
                continue
            if year_of_study is not None and year_of_study_by_run_section.get((str(run.get("id")), str(section_id))) != year_of_study:
                continue
            selected_run_for_section.setdefault(str(section_id), run)

    chosen_ids = {str(run["id"]) for run in selected_run_for_section.values()}
    filtered = []
    seen = set()
    for row in entries:
        run_id = str(row.get("timetable_run_id"))
        if run_id not in chosen_ids:
            continue
        run = by_id.get(run_id)
        entry = _saved_entry(row)
        section_id = str(entry.section_id)
        is_primary = str(entry.faculty_id or "") == str(faculty_id)
        matching_assistant = next((assistant for assistant in entry.assistant_faculty if str(assistant.faculty_id) == str(faculty_id)), None)
        if selected_run_for_section.get(section_id, {}).get("id") != run_id or (not is_primary and matching_assistant is None):
            continue
        identity = (run_id, section_id, entry.day_of_week, entry.period_number, str(entry.subject_id or entry.section_activity_assignment_id or entry.subject_name))
        if identity in seen:
            continue
        seen.add(identity)
        snapshot = row.get("entry_snapshot") if isinstance(row.get("entry_snapshot"), dict) else {}
        teaching_slots = run.get("teaching_slots_snapshot") or []
        order_by_period = {
            _as_int(slot.get("period_number")): _as_int(slot.get("slot_order"), _as_int(slot.get("period_number")))
            for slot in teaching_slots
        }
        slot_orders = [
            order_by_period.get(entry.period_number + offset, entry.period_number + offset)
            for offset in range(entry.period_count)
        ]
        filtered.append({
            "id": str(row.get("id") or ""), "run_id": run_id, "section_id": section_id,
            "section_name": entry.section_name, "branch_name": str(snapshot.get("branch_name") or row.get("branch_name_snapshot") or row.get("branch_name") or ""),
            "subject_id": str(entry.subject_id) if entry.subject_id else None,
            "subject_name": entry.subject_name or entry.subject_code,
            "subject_type": entry.subject_type,
            "faculty_id": str(entry.faculty_id) if entry.faculty_id else None,
            "faculty_name": member["full_name"],
            "faculty_role": "Primary Faculty" if is_primary else "Assistant Faculty",
            "primary_faculty_name": entry.faculty_name or "",
            "assistant_faculty": [item.model_dump(mode="json") for item in entry.assistant_faculty],
            "classroom": " ".join(filter(None, [entry.room_code, entry.room_name])).strip(),
            "day_of_week": entry.day_of_week, "period_number": entry.period_number, "period_count": entry.period_count,
            "slot_orders": slot_orders,
            "start_time": entry.start_time, "end_time": entry.end_time,
        })
    filtered.sort(key=lambda item: (item["day_of_week"], item["start_time"], item["section_name"], item["id"]))
    conflicts = []
    for index, left in enumerate(filtered):
        for right in filtered[index + 1:]:
            if right["day_of_week"] != left["day_of_week"]:
                if right["day_of_week"] > left["day_of_week"]: break
                continue
            if left["section_id"] != right["section_id"] and intervals_overlap(left, right):
                conflicts.append({"day_of_week": left["day_of_week"], "first_entry_id": left["id"], "second_entry_id": right["id"], "message": f"{left['subject_name']} ({left['branch_name']} {left['section_name']}) overlaps {right['subject_name']} ({right['branch_name']} {right['section_name']})."})
    slots = {}
    selected_runs = [by_id[run_id] for run_id in chosen_ids if run_id in by_id]
    for run in selected_runs:
        for slot in run.get("teaching_slots_snapshot") or []:
            order = _as_int(slot.get("slot_order"), _as_int(slot.get("period_number")))
            slots.setdefault((slot.get("day_of_week"), order), {**slot, "slot_order": order, "is_break": False})
        for slot in run.get("break_slots_snapshot") or []:
            order = _as_int(slot.get("slot_order"), _as_int(slot.get("period_number")))
            slots.setdefault((slot.get("day_of_week"), order), {**slot, "slot_order": order, "is_break": True})
    mixed_run_ids = sorted(str(run["id"]) for run in saved_runs if len(_snapshot_branch_ids(run, [row for row in entries if str(row.get("timetable_run_id")) == str(run.get("id"))])) > 1)
    result = {"academic_year": year, "faculty": member, "entries": filtered, "conflicts": conflicts,
            "periods": sorted(slots.values(), key=lambda slot: (slot.get("day_of_week") or 0, slot.get("slot_order") or 0)),
            "selected_run_ids": sorted(chosen_ids), "mixed_branch_run_ids": mixed_run_ids}
    if semester_number is not None:
        result["semester_number"] = semester_number
    if year_of_study is not None:
        result["year_of_study"] = year_of_study
    return result


def get_faculty_timetable(client: Client, branch_id: UUID | None, year_id: UUID | None = None, faculty_id: UUID | None = None, semester_number: int | None = None, year_of_study: int | None = None) -> dict[str, Any]:
    try:
        run_query = client.table("timetable_runs").select("*")
        if year_id:
            run_query = run_query.eq("academic_year_id", str(year_id))
        runs = run_query.execute().data or []
        saved_runs = [run for run in runs if run.get("save_request_id")]
        entries = []
        run_ids = [str(run["id"]) for run in saved_runs] if year_id and faculty_id else []
        if run_ids:
            entries = client.table("timetable_entries").select("*").in_("timetable_run_id", run_ids).execute().data or []
            section_ids = sorted({str(row.get("section_id")) for row in entries if row.get("section_id")})
            if section_ids:
                current_sections = client.table("class_sections").select("id, branch_id").in_("id", section_ids).execute().data or []
                current_branch_by_section = {str(row["id"]): str(row.get("branch_id")) for row in current_sections}
                for run in saved_runs:
                    if not run.get("section_snapshots"):
                        stored_ids = run.get("section_ids_snapshot") or ([run["section_id"]] if run.get("section_id") else [])
                        run["section_snapshots"] = [{"section_id": sid, "branch_id": current_branch_by_section.get(str(sid))} for sid in stored_ids]
        faculty_query = client.table("faculty").select("id, full_name, is_active")
        if branch_id is None and faculty_id:
            faculty_query = faculty_query.eq("id", str(faculty_id))
        else:
            faculty_query = faculty_query.order("full_name")
        faculty = faculty_query.execute().data or []
        eligibility = client.table("faculty_branches").select("faculty_id, branch_id").eq("branch_id", str(branch_id)).execute().data or [] if branch_id else []
        years = client.table("academic_years").select("id, name, is_active").order("start_date", desc=True).execute().data or []
    except Exception:
        raise HTTPException(status_code=503, detail="Faculty timetable data could not be loaded. Check administrator RLS access.") from None
    if not year_id or not faculty_id:
        eligible_ids = {str(row.get("faculty_id")) for row in eligibility}
        return {"academic_years": years, "faculty": [row for row in faculty if row.get("is_active") is True and str(row.get("id")) in eligible_ids]}
    return build_faculty_timetable(str(year_id), str(faculty_id), runs, entries, faculty, years, str(branch_id) if branch_id else None, semester_number, year_of_study)


def get_authenticated_faculty_timetable(client: Client, faculty_id: UUID, year_id: UUID, year_of_study: int, semester_number: int) -> dict[str, Any]:
    """Load only the mapped faculty's saved timetable through a scope-checked RPC."""
    try:
        result = client.rpc("get_faculty_saved_timetable", {
            "p_academic_year_id": str(year_id),
            "p_year_of_study": year_of_study,
            "p_semester_number": semester_number,
        }).execute()
        payload = result.data
        if isinstance(payload, list):
            payload = payload[0] if payload else None
        if not isinstance(payload, dict):
            raise ValueError("Faculty timetable RPC returned an invalid payload.")
    except Exception:
        raise HTTPException(status_code=503, detail="Your saved timetable could not be loaded. The faculty timetable access migration may be required.") from None
    member = payload.get("faculty") or {}
    if str(member.get("id")) != str(faculty_id) or member.get("is_active") is not True:
        raise HTTPException(status_code=404, detail="Active faculty member was not found.")
    return build_faculty_timetable(
        str(year_id), str(faculty_id), payload.get("runs") or [], payload.get("entries") or [],
        [member], [payload.get("academic_year") or {}], None, semester_number, year_of_study,
    )
