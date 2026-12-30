"""Build an in-memory timetable preview with OR-Tools CP-SAT."""

from __future__ import annotations

from collections import Counter, defaultdict
from dataclasses import dataclass
from hashlib import sha256
import json
from time import monotonic
from typing import Any
from uuid import UUID, uuid4

from fastapi import HTTPException
from ortools.sat.python import cp_model
from supabase import Client

from app.schemas.timetable import (
    CandidatePlacementDiagnostic,
    FacultyGenerationDiagnostic,
    GeneratedTimetableEntry,
    GeneratedTeachingSlot,
    SectionPeriodDiagnostic,
    SessionBlockDiagnostic,
    SessionPairConflictDiagnostic,
    SubjectGenerationDiagnostic,
    TimetableGenerationDiagnostics,
    TimetableGenerationResponse,
    ValidationIssue,
)
from app.services.timetable_validation import validate_timetable_inputs
from app.services.time_intervals import intervals_overlap
from app.services.saved_conflicts import saved_cross_branch_occupancies
from app.services.laboratory_faculty import load_laboratory_assignments


@dataclass(frozen=True)
class _Placement:
    section: dict[str, Any]
    subject: dict[str, Any]
    faculty: dict[str, Any] | None
    assistants: tuple[dict[str, Any], ...]
    room: dict[str, Any] | None
    slots: tuple[tuple[int, int], ...]


def _rows(client: Client, table: str, columns: str) -> list[dict[str, Any]]:
    try:
        response = client.table(table).select(columns).execute()
    except Exception:
        raise HTTPException(
            status_code=503,
            detail=f"Could not load '{table}' for timetable generation. Check the signed-in administrator's RLS access and table columns.",
        ) from None
    return response.data or []


def _as_int(value: Any, default: int = 0) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def _slot_order(slot: dict[str, Any]) -> int:
    return _as_int(slot.get("slot_order"), _as_int(slot.get("period_number")))


def _input_fingerprint(data: dict[str, Any], academic_year_id: UUID, section_ids: list[UUID]) -> str:
    snapshot = {
        "academic_year_id": str(academic_year_id),
        "section_ids": sorted(str(section_id) for section_id in section_ids),
        "data": data,
    }
    canonical = json.dumps(snapshot, sort_keys=True, separators=(",", ":"), default=str)
    return sha256(canonical.encode("utf-8")).hexdigest()


def _clock(value: Any) -> str:
    return str(value or "")[:5]


def _subject_blocks(subject: dict[str, Any]) -> list[int]:
    periods = _as_int(subject.get("periods_per_week"))
    consecutive = _as_int(subject.get("consecutive_periods"), 1)
    blocks = [consecutive] * (periods // consecutive)
    if periods % consecutive:
        blocks.append(periods % consecutive)
    return blocks


def _ordered_teaching_blocks(
    teaching_slots: dict[tuple[int, int], dict[str, Any]], length: int,
) -> list[tuple[tuple[int, int], ...]]:
    """Return consecutive teaching-slot windows in saved day/slot order.

    `period_number` is an availability and storage coordinate. Breaks and
    historical schedules can make those values non-consecutive, so it cannot
    be used to decide whether two teaching slots are adjacent.
    """
    by_day: dict[int, list[tuple[int, int]]] = defaultdict(list)
    for key in teaching_slots:
        by_day[key[0]].append(key)
    blocks = []
    for day, keys in by_day.items():
        keys.sort(key=lambda key: (_slot_order(teaching_slots[key]), key[1]))
        blocks.extend(tuple(keys[index:index + length]) for index in range(len(keys) - length + 1))
    return blocks


def _consecutive_starts(
    slots: set[tuple[int, int]],
    teaching_slots: dict[tuple[int, int], dict[str, Any]],
    length: int,
) -> list[tuple[int, int]]:
    return [block[0] for block in _ordered_teaching_blocks(teaching_slots, length) if all(key in slots for key in block)]


def _session_pair_analysis(blocks: list[SessionBlockDiagnostic]) -> list[SessionPairConflictDiagnostic]:
    reports = []
    for first_index, first in enumerate(blocks):
        for second in blocks[first_index + 1:]:
            candidate_pairs = 0
            compatible_pairs = 0
            conflict_pairs = 0
            categories: set[str] = set()
            examples: list[str] = []
            for left in first.candidate_placements:
                left_periods = left.slot_periods or [left.start_period + offset for offset in range(left.period_count)]
                left_slots = {(left.day_of_week, period) for period in left_periods}
                for right in second.candidate_placements:
                    candidate_pairs += 1
                    right_periods = right.slot_periods or [right.start_period + offset for offset in range(right.period_count)]
                    right_slots = {(right.day_of_week, period) for period in right_periods}
                    overlap = bool(left_slots & right_slots)
                    reasons = set()
                    if overlap and first.section_id == second.section_id:
                        reasons.add("Section overlap")
                    left_faculty_ids = set(left.assistant_faculty_ids) | ({left.faculty_id} if left.faculty_id is not None else set())
                    right_faculty_ids = set(right.assistant_faculty_ids) | ({right.faculty_id} if right.faculty_id is not None else set())
                    if overlap and left_faculty_ids & right_faculty_ids:
                        reasons.add("Same faculty at the same time")
                    if overlap and left.classroom_id is not None and left.classroom_id == right.classroom_id:
                        reasons.add("Same classroom at the same time")
                    if reasons:
                        conflict_pairs += 1
                        categories.update(reasons)
                        if len(examples) < 5:
                            left_end = left_periods[-1]
                            right_end = right_periods[-1]
                            examples.append(
                                f"Day {left.day_of_week}, {first.subject_code} block {first.block_index} P{left.start_period}-P{left_end} "
                                f"(faculty {left.faculty_id}, room {left.classroom_id}) overlaps "
                                f"{second.subject_code} block {second.block_index} P{right.start_period}-P{right_end} "
                                f"(faculty {right.faculty_id}, room {right.classroom_id}): {', '.join(sorted(reasons))}."
                            )
                    else:
                        compatible_pairs += 1
            reports.append(SessionPairConflictDiagnostic(
                first_section_name=first.section_name,
                first_subject_code=first.subject_code,
                first_block_index=first.block_index,
                second_section_name=second.section_name,
                second_subject_code=second.subject_code,
                second_block_index=second.block_index,
                candidate_pair_count=candidate_pairs,
                compatible_pair_count=compatible_pairs,
                conflict_pair_count=conflict_pairs,
                conflict_categories=sorted(categories),
                conflict_examples=examples,
                forced_pairwise_conflict=candidate_pairs > 0 and compatible_pairs == 0,
            ))
    return reports


def _diagnostic_snapshot(
    sections_by_id: dict[str, dict[str, Any]],
    selected_subjects: dict[str, list[dict[str, Any]]],
    active_faculty: dict[str, dict[str, Any]],
    faculty_for_subject: dict[str, list[dict[str, Any]]],
    available: dict[str, set[tuple[int, int]]],
    rooms_by_id: dict[str, dict[str, Any]],
    teaching_slots: dict[tuple[int, int], dict[str, Any]],
    fixed_activity_slots: dict[str, set[tuple[int, int]]],
    lab_assignments_by_offering: dict[tuple[str, str], dict[str, Any]] | None = None,
) -> TimetableGenerationDiagnostics:
    teaching_keys = set(teaching_slots)
    section_reports: list[SectionPeriodDiagnostic] = []
    subject_reports: list[SubjectGenerationDiagnostic] = []
    session_reports: list[SessionBlockDiagnostic] = []
    subject_occurrences: dict[str, int] = defaultdict(int)

    for section_id, section in sections_by_id.items():
        subjects = selected_subjects.get(section_id, [])
        required = sum(_as_int(subject.get("periods_per_week")) for subject in subjects)
        available_count = max(0, len(teaching_keys) - len(fixed_activity_slots.get(section_id, set())))
        section_reports.append(SectionPeriodDiagnostic(
            section_id=UUID(section_id),
            section_name=str(section.get("section_name") or section_id),
            required_periods=required,
            available_periods=available_count,
            unused_periods_before_conflicts=available_count - required,
        ))
        for subject in subjects:
            subject_id = str(subject["id"])
            subject_occurrences[subject_id] += 1
            subject_type = str(subject.get("subject_type", "")).lower()
            activity_type = str(subject.get("activity_type") or "normal").lower()
            faculty_free = activity_type in {"library", "no_class", "seminar"}
            subject_label = str(subject.get("subject_code") or subject.get("subject_name") or subject_id)
            explicit_room_id = str(subject.get("classroom_id") or "")
            room_id = explicit_room_id if faculty_free else str(explicit_room_id or section.get("fixed_classroom_id") or "")
            room = rooms_by_id.get(room_id)
            expected_type = "lab" if subject_type == "lab" else "classroom"
            try:
                student_count = int(section.get("student_count") or 0)
            except (TypeError, ValueError):
                student_count = -1

            room_problem = None
            if faculty_free and not explicit_room_id:
                room_problem = None
            elif not room_id:
                room_problem = "No subject override or section fixed classroom is assigned."
            elif room is None:
                room_problem = f"Resolved classroom {room_id} is missing or not visible."
            elif room.get("is_active") is not True:
                room_problem = f"Resolved classroom {room.get('room_code') or room_id} is inactive."
            elif not faculty_free and str(room.get("room_type", "")).lower() != expected_type:
                room_problem = f"Resolved classroom {room.get('room_code') or room_id} has type '{room.get('room_type')}', expected '{expected_type}'."
            elif _as_int(room.get("capacity")) < student_count:
                room_problem = f"Resolved classroom {room.get('room_code') or room_id} seats {_as_int(room.get('capacity'))}, below the section size of {student_count}."
            room_valid = room_problem is None

            periods = _as_int(subject.get("periods_per_week"))
            consecutive = _as_int(subject.get("consecutive_periods"), 1)
            lab_assignment = (lab_assignments_by_offering or {}).get((section_id, subject_id)) if subject_type == "lab" else None
            lab_faculty_ids = [str((lab_assignment or {}).get("primary_faculty_id") or ""), *(lab_assignment or {}).get("assistant_faculty_ids", [])]
            assigned = [] if faculty_free else (
                [active_faculty[faculty_id] for faculty_id in lab_faculty_ids if faculty_id in active_faculty]
                if subject_type == "lab" else faculty_for_subject.get(subject_id, [])
            )
            eligible = []
            if subject_type == "lab":
                if lab_assignment and len(assigned) == len(lab_faculty_ids) and lab_faculty_ids and all(
                    len(available.get(str(faculty["id"]), set()) & teaching_keys) >= periods
                    and _consecutive_starts(available.get(str(faculty["id"]), set()) & teaching_keys, teaching_slots, consecutive)
                    for faculty in assigned
                ):
                    eligible = assigned
            else:
                for faculty in assigned:
                    faculty_id = str(faculty["id"])
                    faculty_slots = available.get(faculty_id, set()) & teaching_keys
                    if len(faculty_slots) >= periods:
                        eligible.append(faculty)

            candidate_counts = []
            candidate_starts_per_block = []
            for block_index, block_length in enumerate(_subject_blocks(subject)):
                candidate_count = 0
                candidate_starts = []
                block_faculty_ids: set[str] = set()
                candidate_placements = []
                for block in _ordered_teaching_blocks(teaching_slots, block_length):
                    day, start_period = block[0]
                    if any(key in fixed_activity_slots.get(section_id, set()) for key in block):
                        continue
                    if not room_valid:
                        available_assignees = []
                    elif subject_type == "lab":
                        available_assignees = [assigned[0]] if eligible and all(
                            all(key in available.get(str(faculty["id"]), set()) for key in block) for faculty in assigned
                        ) else []
                    else:
                        available_assignees = [faculty for faculty in assigned if all(key in available.get(str(faculty["id"]), set()) for key in block)]
                    if faculty_free and room_valid:
                        candidate_count += 1
                        candidate_starts.append(f"Day {day}, periods {', '.join(str(key[1]) for key in block)}")
                        if explicit_room_id:
                            candidate_placements.append(CandidatePlacementDiagnostic(day_of_week=day, start_period=start_period, period_count=block_length, slot_periods=[key[1] for key in block], classroom_id=UUID(room_id)))
                        else:
                            candidate_placements.append(CandidatePlacementDiagnostic(day_of_week=day, start_period=start_period, period_count=block_length, slot_periods=[key[1] for key in block]))
                    else:
                        candidate_count += len(available_assignees)
                    if available_assignees:
                        candidate_starts.append(f"Day {day}, periods {', '.join(str(key[1]) for key in block)}")
                        block_faculty_ids.update(str(faculty["id"]) for faculty in available_assignees)
                        candidate_placements.extend(CandidatePlacementDiagnostic(
                            day_of_week=day,
                            start_period=start_period,
                            period_count=block_length,
                            slot_periods=[key[1] for key in block],
                            faculty_id=UUID(str(faculty["id"])),
                            assistant_faculty_ids=[UUID(str(item["id"])) for item in (assigned if subject_type == "lab" else []) if str(item["id"]) != str(faculty["id"])],
                            classroom_id=UUID(room_id) if room_id else None,
                        ) for faculty in available_assignees)
                candidate_counts.append(candidate_count)
                candidate_starts_per_block.append(candidate_starts)
                session_reports.append(SessionBlockDiagnostic(
                    section_id=UUID(section_id),
                    section_name=str(section.get("section_name") or section_id),
                    subject_id=UUID(subject_id),
                    subject_code=str(subject.get("subject_code") or ""),
                    block_index=block_index + 1,
                    required_period_count=block_length,
                    candidate_placement_count=candidate_count,
                    candidate_starts=candidate_starts,
                    candidate_faculty_ids=[UUID(faculty_id) for faculty_id in sorted(block_faculty_ids)],
                    candidate_placements=candidate_placements,
                ))

            lab_starts = len(_consecutive_starts(teaching_keys, teaching_slots, consecutive)) if subject_type == "lab" else None
            subject_reports.append(SubjectGenerationDiagnostic(
                section_id=UUID(section_id),
                section_name=str(section.get("section_name") or section_id),
                subject_id=UUID(subject_id),
                subject_code=str(subject.get("subject_code") or ""),
                subject_name=str(subject.get("subject_name") or ""),
                subject_type=subject_type,
                activity_type=activity_type,
                required_periods=periods,
                consecutive_periods=consecutive,
                eligible_faculty=[str(faculty.get("full_name") or faculty.get("id")) for faculty in eligible],
                duplicate_faculty_mapping_count=max(0, len(assigned) - len({str(faculty.get("id")) for faculty in assigned})),
                resolved_classroom_id=UUID(room_id) if room_id else None,
                resolved_classroom_code=str(room.get("room_code")) if room else None,
                classroom_valid=room_valid,
                classroom_problem=room_problem,
                consecutive_lab_starts=lab_starts,
                candidate_placements_per_block=candidate_counts,
                candidate_starts_per_block=candidate_starts_per_block,
            ))

    active_assignments_by_faculty: dict[str, set[str]] = defaultdict(set)
    subject_by_id = {
        str(subject.get("id")): subject
        for section_subjects in selected_subjects.values()
        for subject in section_subjects
    }
    for subject_id, faculty_rows in faculty_for_subject.items():
        if subject_id not in subject_occurrences:
            continue
        for faculty in faculty_rows:
            active_assignments_by_faculty[str(faculty["id"])].add(subject_id)
    for (section_id, subject_id), assignment in (lab_assignments_by_offering or {}).items():
        if section_id not in selected_subjects or not any(str(row.get("id")) == subject_id for row in selected_subjects[section_id]):
            continue
        for faculty_id in [str(assignment.get("primary_faculty_id") or ""), *assignment.get("assistant_faculty_ids", [])]:
            if faculty_id in active_faculty:
                active_assignments_by_faculty[faculty_id].add(subject_id)

    faculty_reports = []
    for faculty_id, faculty in active_faculty.items():
        subject_ids = active_assignments_by_faculty.get(faculty_id, set())
        if not subject_ids:
            continue
        assigned_upper_bound = sum(
            _as_int(subject_by_id[subject_id].get("periods_per_week")) * subject_occurrences.get(subject_id, 0)
            for subject_id in subject_ids
            if subject_id in subject_by_id
        )
        available_count = len(available.get(faculty_id, set()) & teaching_keys)
        raw_limit = faculty.get("max_weekly_periods")
        limit = _as_int(raw_limit, -1) if raw_limit is not None else -1
        faculty_reports.append(FacultyGenerationDiagnostic(
            faculty_id=UUID(faculty_id),
            faculty_name=str(faculty.get("full_name") or faculty_id),
            weekly_limit=limit if limit >= 0 else None,
            assigned_subject_period_upper_bound=assigned_upper_bound,
            available_teaching_periods=available_count,
            workload_excess=max(0, assigned_upper_bound - limit) if limit >= 0 else 0,
            availability_shortfall=max(0, assigned_upper_bound - available_count),
        ))

    return TimetableGenerationDiagnostics(
        section_periods=section_reports,
        subjects=subject_reports,
        session_blocks=session_reports,
        faculty=faculty_reports,
        notes=[
            "Faculty assigned-subject periods are an upper bound when multiple faculty members can teach the same subject; the solver may distribute those placements.",
            "Candidate placement counts are before section, faculty, room, and workload conflict constraints are combined.",
        ],
    )


def _collect_data(client: Client, section_ids: list[UUID], branch_id: UUID) -> dict[str, Any]:
    section_id_strings = {str(value) for value in section_ids}
    sections = [row for row in _rows(client, "class_sections", "id, academic_year_id, branch_id, year_of_study, semester_number, section_name, student_count, fixed_classroom_id") if str(row.get("id")) in section_id_strings]
    academic_years = _rows(client, "academic_years", "id, name, is_active")
    branches = _rows(client, "branches", "id, code, name")
    subjects = _rows(client, "subjects", "id, subject_code, subject_name, abbreviation, branch_id, year_of_study, semester_number, subject_type, activity_type, periods_per_week, consecutive_periods, is_active, classroom_id")
    faculty = _rows(client, "faculty", "id, full_name, max_weekly_periods, is_active")
    faculty_branches = _rows(client, "faculty_branches", "faculty_id, branch_id")
    assignments = _rows(client, "faculty_subjects", "faculty_id, subject_id")
    availability = _rows(client, "faculty_availability", "faculty_id, day_of_week, period_number, is_available")
    classrooms = _rows(client, "classrooms", "id, room_code, room_name, room_type, capacity, is_active")
    try:
        slots = client.table("time_slots").select("id, branch_id, day_of_week, slot_order, period_number, start_time, end_time, is_break, is_enabled, is_demo").eq("branch_id", str(branch_id)).eq("is_demo", False).execute().data or []
    except Exception:
        # The generator must never accidentally consume demo rows. Unlike readiness,
        # there is no safe fallback if the isolation flag cannot be queried.
        raise HTTPException(
            status_code=503,
            detail="Could not read regular time slots for the selected branch. Verify the branch-scoped time_slots schema and administrator RLS access before generating a preview.",
        ) from None
    try:
        section_activities = (
            client.table("section_activity_assignments")
            .select("id, section_id, time_slot_id, day_of_week, period_number, activity_type, custom_activity_id, custom_activity_name")
            .in_("section_id", list(section_id_strings))
            .execute()
            .data
            or []
        ) if section_id_strings else []
    except Exception:
        raise HTTPException(
            status_code=503,
            detail="Could not load 'section_activity_assignments' for the selected sections. Check the signed-in administrator's RLS access and table columns.",
        ) from None
    lab_offerings = {
        (str(section.get("id")), str(subject.get("id")))
        for section in sections for subject in subjects
        if subject.get("is_active") is True
        and str(subject.get("subject_type") or "").lower() == "lab"
        and str(subject.get("activity_type") or "normal").lower() == "normal"
        and str(section.get("branch_id")) == str(subject.get("branch_id"))
        and _as_int(section.get("year_of_study"), -1) == _as_int(subject.get("year_of_study"), -2)
        and _as_int(section.get("semester_number"), -1) == _as_int(subject.get("semester_number"), -2)
    }
    lab_assignments = load_laboratory_assignments(client, [section_id for section_id, _ in lab_offerings]) if lab_offerings else []
    lab_assignments = [row for row in lab_assignments if (row["section_id"], row["subject_id"]) in lab_offerings]
    return {"sections": sections, "academic_years": academic_years, "branches": branches, "subjects": subjects, "faculty": faculty, "faculty_branches": faculty_branches, "assignments": assignments, "lab_assignments": lab_assignments, "availability": availability, "classrooms": classrooms, "slots": slots, "section_activities": section_activities}


def _validate_generated_entries(
    entries: list[GeneratedTimetableEntry],
    data: dict[str, Any],
    sections_by_id: dict[str, dict[str, Any]],
    selected_subjects: dict[str, list[dict[str, Any]]],
    teaching_slots: dict[tuple[int, int], dict[str, Any]],
) -> list[ValidationIssue]:
    """Independently verify the solved entries against the exact input snapshot."""
    issues: list[ValidationIssue] = []
    subjects_by_section_id = {
        (section_id, str(subject["id"])): subject
        for section_id, subjects in selected_subjects.items()
        for subject in subjects
    }
    faculty_by_id = {str(row["id"]): row for row in data["faculty"]}
    rooms_by_id = {str(row["id"]): row for row in data["classrooms"]}
    faculty_subject_pairs = {
        (str(row.get("faculty_id")), str(row.get("subject_id")))
        for row in data["assignments"]
    }
    lab_assignments_by_offering = {
        (str(row.get("section_id")), str(row.get("subject_id"))): row
        for row in data.get("lab_assignments", [])
    }
    branch_eligibility = {(str(row.get("faculty_id")), str(row.get("branch_id"))) for row in data.get("faculty_branches", [])}
    availability = {
        (str(row.get("faculty_id")), _as_int(row.get("day_of_week")), _as_int(row.get("period_number")))
        for row in data["availability"] if row.get("is_available") is True
    }
    slots_by_id = {str(row.get("id")): row for row in data["slots"] if row.get("id") is not None}
    fixed_assignments: dict[str, tuple[str, int, int, str, str | None, str | None]] = {}
    for assignment in data["section_activities"]:
        slot = slots_by_id.get(str(assignment.get("time_slot_id")))
        if slot and str(assignment.get("section_id")) in sections_by_id:
            fixed_assignments[str(assignment.get("id"))] = (
                str(assignment.get("section_id")),
                _as_int(slot.get("day_of_week")),
                _as_int(slot.get("period_number")),
                str(assignment.get("activity_type") or "").lower(),
                str(assignment.get("custom_activity_id")) if assignment.get("custom_activity_id") else None,
                str(assignment.get("custom_activity_name")) if assignment.get("custom_activity_name") is not None else None,
            )

    section_occupancy: dict[tuple[str, int, int], list[GeneratedTimetableEntry]] = defaultdict(list)
    faculty_occupancy: dict[tuple[str, int, int], list[GeneratedTimetableEntry]] = defaultdict(list)
    room_occupancy: dict[tuple[str, int, int], list[GeneratedTimetableEntry]] = defaultdict(list)
    faculty_load: Counter[str] = Counter()
    actual_blocks: dict[tuple[str, str], list[int]] = defaultdict(list)
    seen_fixed_ids: set[str] = set()

    for entry in entries:
        section_id = str(entry.section_id)
        section = sections_by_id.get(section_id)
        if section is None:
            issues.append(ValidationIssue(code="generated_unknown_section", message=f"Generated entry references section {entry.section_id}, which is not in the selected sections.", severity="error", section_id=entry.section_id))
            continue
        if entry.section_name != str(section.get("section_name") or ""):
            issues.append(ValidationIssue(code="generated_stale_section_name", message=f"Generated section name for {entry.section_id} does not match the current section record.", severity="error", section_id=entry.section_id))

        assignment_id = str(entry.section_activity_assignment_id) if entry.section_activity_assignment_id else None
        if assignment_id:
            expected = fixed_assignments.get(assignment_id)
            actual = (section_id, entry.day_of_week, entry.period_number, entry.activity_type)
            if expected is None or expected[:4] != actual:
                issues.append(ValidationIssue(code="generated_section_activity_mismatch", message=f"Generated section activity {assignment_id} does not match its current assignment, day, period, or type.", severity="error", section_id=entry.section_id))
            else:
                seen_fixed_ids.add(assignment_id)
                expected_name = expected[5] or {"library": "Library", "no_class": "No Class", "seminar": "Seminar"}.get(expected[3], "Section activity")
                if entry.subject_name != expected_name:
                    issues.append(ValidationIssue(code="generated_section_activity_name", message=f"Generated activity label for assignment {assignment_id} does not match its current type.", severity="error", section_id=entry.section_id))
                if entry.custom_activity_id != (UUID(expected[4]) if expected[4] else None) or entry.custom_activity_name != expected[5]:
                    issues.append(ValidationIssue(code="generated_custom_activity_mismatch", message=f"Generated custom activity details for assignment {assignment_id} do not match its current assignment.", severity="error", section_id=entry.section_id))
            if entry.period_count != 1 or entry.faculty_id is not None or entry.assistant_faculty or entry.classroom_id is not None:
                issues.append(ValidationIssue(code="generated_section_activity_resources", message=f"Fixed section activity {assignment_id} must occupy one period and cannot have faculty or classroom assignments.", severity="error", section_id=entry.section_id))
        elif entry.activity_type != "normal":
            issues.append(ValidationIssue(code="generated_unassigned_activity", message=f"Generated {entry.subject_name} is not linked to a current section activity assignment.", severity="error", section_id=entry.section_id, subject_id=entry.subject_id))
        else:
            subject_id = str(entry.subject_id) if entry.subject_id else ""
            subject = subjects_by_section_id.get((section_id, subject_id))
            if subject is None or subject.get("is_active") is not True:
                issues.append(ValidationIssue(code="generated_unknown_subject", message=f"Generated subject {entry.subject_id} is not an active subject for section {section.get('section_name')}.", severity="error", section_id=entry.section_id, subject_id=entry.subject_id))
            else:
                if entry.subject_name != str(subject.get("subject_name") or "") or entry.subject_code != str(subject.get("subject_code") or ""):
                    issues.append(ValidationIssue(code="generated_stale_subject_name", message=f"Generated subject details for {subject.get('subject_code') or subject_id} do not match the current subject record.", severity="error", section_id=entry.section_id, subject_id=entry.subject_id))
                if entry.subject_type != str(subject.get("subject_type") or "").lower() or entry.activity_type != "normal":
                    issues.append(ValidationIssue(code="generated_subject_type_mismatch", message=f"Generated type for subject {subject.get('subject_code') or subject_id} does not match its current subject record.", severity="error", section_id=entry.section_id, subject_id=entry.subject_id))
                actual_blocks[(section_id, subject_id)].append(entry.period_count)
                is_lab = str(subject.get("subject_type") or "").lower() == "lab"
                lab_assignment = lab_assignments_by_offering.get((section_id, subject_id))
                expected_assistants = sorted((lab_assignment or {}).get("assistant_faculty_ids", []))
                actual_assistants = [str(item.faculty_id) for item in entry.assistant_faculty]
                if is_lab and (not lab_assignment or str(entry.faculty_id or "") != str((lab_assignment or {}).get("primary_faculty_id") or "") or sorted(actual_assistants) != expected_assistants or len(actual_assistants) != len(set(actual_assistants))):
                    issues.append(ValidationIssue(code="generated_lab_faculty_mismatch", message=f"Primary and assistant faculty for laboratory subject {subject.get('subject_code') or subject_id} do not match its current section-specific assignment.", severity="error", section_id=entry.section_id, subject_id=entry.subject_id))
                if not is_lab and entry.assistant_faculty:
                    issues.append(ValidationIssue(code="generated_theory_assistant_faculty", message=f"Theory subject {subject.get('subject_code') or subject_id} cannot contain assistant faculty assignments.", severity="error", section_id=entry.section_id, subject_id=entry.subject_id))
                expected_room_id = str(subject.get("classroom_id") or section.get("fixed_classroom_id") or "")
                if not entry.faculty_id:
                    issues.append(ValidationIssue(code="generated_subject_without_faculty", message=f"Subject {subject.get('subject_code') or subject_id} has no faculty in the generated entry.", severity="error", section_id=entry.section_id, subject_id=entry.subject_id))
                else:
                    faculty_id = str(entry.faculty_id)
                    faculty = faculty_by_id.get(faculty_id)
                    if not faculty or faculty.get("is_active") is not True:
                        issues.append(ValidationIssue(code="generated_inactive_faculty", message=f"Generated faculty {entry.faculty_id} is missing or inactive.", severity="error", section_id=entry.section_id, subject_id=entry.subject_id, faculty_id=entry.faculty_id))
                    elif entry.faculty_name != str(faculty.get("full_name") or ""):
                        issues.append(ValidationIssue(code="generated_stale_faculty_name", message=f"Generated faculty details for {faculty.get('full_name') or faculty_id} do not match the current faculty record.", severity="error", section_id=entry.section_id, subject_id=entry.subject_id, faculty_id=entry.faculty_id))
                    if not is_lab and (faculty_id, subject_id) not in faculty_subject_pairs:
                        issues.append(ValidationIssue(code="generated_unassigned_faculty", message=f"Faculty {entry.faculty_name or entry.faculty_id} is not currently assigned to subject {entry.subject_code or subject_id}.", severity="error", section_id=entry.section_id, subject_id=entry.subject_id, faculty_id=entry.faculty_id))
                    if is_lab and lab_assignment and faculty_id != str(lab_assignment.get("primary_faculty_id")):
                        issues.append(ValidationIssue(code="generated_wrong_lab_primary", message=f"Faculty {entry.faculty_name or entry.faculty_id} is not the assigned primary faculty for laboratory subject {entry.subject_code or subject_id}.", severity="error", section_id=entry.section_id, subject_id=entry.subject_id, faculty_id=entry.faculty_id))
                    if is_lab and (faculty_id, str(section.get("branch_id"))) not in branch_eligibility:
                        issues.append(ValidationIssue(code="generated_lab_primary_branch_ineligible", message=f"Primary faculty {entry.faculty_name or faculty_id} is not eligible for this section's branch.", severity="error", section_id=entry.section_id, subject_id=entry.subject_id, faculty_id=entry.faculty_id))
                if is_lab:
                    for assistant in entry.assistant_faculty:
                        assistant_id = str(assistant.faculty_id)
                        member = faculty_by_id.get(assistant_id)
                        if not member or member.get("is_active") is not True:
                            issues.append(ValidationIssue(code="generated_inactive_assistant_faculty", message=f"Assistant faculty {assistant_id} is missing or inactive.", severity="error", section_id=entry.section_id, subject_id=entry.subject_id, faculty_id=assistant.faculty_id))
                        elif assistant.faculty_name != str(member.get("full_name") or ""):
                            issues.append(ValidationIssue(code="generated_stale_assistant_faculty_name", message=f"Generated assistant faculty details for {assistant_id} do not match the current faculty record.", severity="error", section_id=entry.section_id, subject_id=entry.subject_id, faculty_id=assistant.faculty_id))
                        if (assistant_id, str(section.get("branch_id"))) not in branch_eligibility:
                            issues.append(ValidationIssue(code="generated_lab_assistant_branch_ineligible", message=f"Assistant faculty {assistant.faculty_name or assistant_id} is not eligible for this section's branch.", severity="error", section_id=entry.section_id, subject_id=entry.subject_id, faculty_id=assistant.faculty_id))
                if not entry.classroom_id or str(entry.classroom_id) != expected_room_id:
                    issues.append(ValidationIssue(code="generated_wrong_classroom", message=f"Subject {subject.get('subject_code') or subject_id} does not use its current resolved classroom assignment.", severity="error", section_id=entry.section_id, subject_id=entry.subject_id, classroom_id=entry.classroom_id))
                else:
                    room = rooms_by_id.get(str(entry.classroom_id))
                    expected_type = "lab" if str(subject.get("subject_type") or "").lower() == "lab" else "classroom"
                    if not room or room.get("is_active") is not True:
                        issues.append(ValidationIssue(code="generated_inactive_classroom", message=f"Generated classroom {entry.classroom_id} is missing or inactive.", severity="error", section_id=entry.section_id, subject_id=entry.subject_id, classroom_id=entry.classroom_id))
                    else:
                        if str(room.get("room_type") or "").lower() != expected_type:
                            issues.append(ValidationIssue(code="generated_wrong_room_type", message=f"Subject {subject.get('subject_code') or subject_id} requires a {expected_type} but received {room.get('room_type')}.", severity="error", section_id=entry.section_id, subject_id=entry.subject_id, classroom_id=entry.classroom_id))
                        if _as_int(room.get("capacity")) < _as_int(section.get("student_count")):
                            issues.append(ValidationIssue(code="generated_room_capacity", message=f"Classroom {room.get('room_code') or entry.classroom_id} cannot seat section {section.get('section_name')}.", severity="error", section_id=entry.section_id, subject_id=entry.subject_id, classroom_id=entry.classroom_id))
                        if entry.room_name != str(room.get("room_name") or "") or entry.room_code != str(room.get("room_code") or ""):
                            issues.append(ValidationIssue(code="generated_stale_classroom_name", message=f"Generated classroom details for {room.get('room_code') or entry.classroom_id} do not match the current classroom record.", severity="error", section_id=entry.section_id, subject_id=entry.subject_id, classroom_id=entry.classroom_id))

        if entry.period_count < 1:
            issues.append(ValidationIssue(code="generated_invalid_period_count", message=f"Generated entry at day {entry.day_of_week}, period {entry.period_number} has an invalid period count.", severity="error", section_id=entry.section_id, subject_id=entry.subject_id))
            continue
        day_slots = sorted(
            (key for key in teaching_slots if key[0] == entry.day_of_week),
            key=lambda key: (_slot_order(teaching_slots[key]), key[1]),
        )
        start_index = next((index for index, key in enumerate(day_slots) if key[1] == entry.period_number), None)
        entry_keys = day_slots[start_index:start_index + entry.period_count] if start_index is not None else []
        if len(entry_keys) != entry.period_count:
            issues.append(ValidationIssue(code="generated_break_or_missing_slot", message=f"Generated entry for section {section.get('section_name')} does not map to {entry.period_count} consecutive teaching slots starting on day {entry.day_of_week}, period {entry.period_number}.", severity="error", section_id=entry.section_id, subject_id=entry.subject_id, faculty_id=entry.faculty_id, classroom_id=entry.classroom_id))
            continue
        for day, period in entry_keys:
            key = (day, period)
            section_occupancy[(section_id, day, period)].append(entry)
            if entry.faculty_id:
                faculty_id = str(entry.faculty_id)
                faculty_occupancy[(faculty_id, day, period)].append(entry)
                faculty_load[faculty_id] += 1
                if (faculty_id, day, period) not in availability:
                    issues.append(ValidationIssue(code="generated_faculty_unavailable", message=f"{entry.faculty_name or entry.faculty_id} is unavailable on day {day}, period {period} for {entry.subject_code or entry.subject_name}.", severity="error", section_id=entry.section_id, subject_id=entry.subject_id, faculty_id=entry.faculty_id))
            for assistant in entry.assistant_faculty:
                assistant_id = str(assistant.faculty_id)
                faculty_occupancy[(assistant_id, day, period)].append(entry)
                faculty_load[assistant_id] += 1
                if (assistant_id, day, period) not in availability:
                    issues.append(ValidationIssue(code="generated_assistant_unavailable", message=f"Assistant faculty {assistant.faculty_name or assistant_id} is unavailable on day {day}, period {period} for {entry.subject_code or entry.subject_name}.", severity="error", section_id=entry.section_id, subject_id=entry.subject_id, faculty_id=assistant.faculty_id))
            if entry.classroom_id:
                room_occupancy[(str(entry.classroom_id), day, period)].append(entry)

    for key, assigned in section_occupancy.items():
        if len(assigned) > 1:
            first = assigned[0]
            issues.append(ValidationIssue(code="generated_section_conflict", message=f"Section {sections_by_id[key[0]].get('section_name')} has multiple assignments on day {key[1]}, period {key[2]}.", severity="error", section_id=first.section_id))
    for key, assigned in faculty_occupancy.items():
        if len(assigned) > 1:
            first = assigned[0]
            faculty = faculty_by_id.get(key[0], {})
            issues.append(ValidationIssue(code="generated_faculty_conflict", message=f"Faculty {faculty.get('full_name') or key[0]} has multiple classes on day {key[1]}, period {key[2]}.", severity="error", section_id=first.section_id, subject_id=first.subject_id, faculty_id=first.faculty_id))
    for key, assigned in room_occupancy.items():
        if len(assigned) > 1:
            first = assigned[0]
            room = rooms_by_id.get(key[0], {})
            issues.append(ValidationIssue(code="generated_classroom_conflict", message=f"Classroom {room.get('room_code') or key[0]} is double-booked on day {key[1]}, period {key[2]}.", severity="error", section_id=first.section_id, subject_id=first.subject_id, classroom_id=first.classroom_id))
    for faculty_id, faculty in faculty_by_id.items():
        limit = faculty.get("max_weekly_periods")
        maximum = _as_int(limit, -1) if limit is not None else -1
        if faculty.get("is_active") is True and maximum >= 0 and faculty_load[faculty_id] > maximum:
            issues.append(ValidationIssue(code="generated_faculty_workload", message=f"Faculty {faculty.get('full_name') or faculty_id} is assigned {faculty_load[faculty_id]} periods, above the weekly limit of {limit}.", severity="error", faculty_id=UUID(faculty_id)))

    for (section_id, subject_id), subject in subjects_by_section_id.items():
        expected_blocks = sorted(_subject_blocks(subject))
        actual = sorted(actual_blocks.get((section_id, subject_id), []))
        if actual != expected_blocks:
            issues.append(ValidationIssue(code="generated_subject_periods_mismatch", message=f"Section {sections_by_id[section_id].get('section_name')} subject {subject.get('subject_code') or subject_id} requires blocks {expected_blocks} but the preview contains {actual}.", severity="error", section_id=UUID(section_id), subject_id=UUID(subject_id)))

    for assignment_id in set(fixed_assignments) - seen_fixed_ids:
        section_id = fixed_assignments[assignment_id][0]
        issues.append(ValidationIssue(code="generated_missing_section_activity", message=f"Current section activity assignment {assignment_id} for section {sections_by_id[section_id].get('section_name')} is missing from the generated preview.", severity="error", section_id=UUID(section_id)))
    return issues


def _entries_for_solution(
    solver: cp_model.CpSolver,
    variables: list[Any],
    placement_by_var: dict[int, _Placement],
    fixed_activity_rows: list[tuple[dict[str, Any], dict[str, Any]]],
    sections_by_id: dict[str, dict[str, Any]],
    teaching_slots: dict[tuple[int, int], dict[str, Any]],
) -> tuple[list[GeneratedTimetableEntry], list[Any]]:
    generated: list[GeneratedTimetableEntry] = []
    selected_variables = []
    for variable in variables:
        if not solver.BooleanValue(variable):
            continue
        selected_variables.append(variable)
        placement = placement_by_var[variable.Index()]
        first_key, last_key = placement.slots[0], placement.slots[-1]
        first_slot, last_slot = teaching_slots[first_key], teaching_slots[last_key]
        generated.append(GeneratedTimetableEntry(
            section_id=UUID(str(placement.section["id"])),
            section_name=str(placement.section.get("section_name") or ""),
            subject_id=UUID(str(placement.subject["id"])),
            subject_code=str(placement.subject.get("subject_code") or ""),
            subject_name=str(placement.subject.get("subject_name") or ""),
            subject_type=str(placement.subject.get("subject_type")).lower(),
            activity_type=str(placement.subject.get("activity_type") or "normal").lower(),
            faculty_id=UUID(str(placement.faculty["id"])) if placement.faculty else None,
            faculty_name=str(placement.faculty.get("full_name") or "") if placement.faculty else None,
            assistant_faculty=[{
                "faculty_id": UUID(str(assistant["id"])),
                "faculty_name": str(assistant.get("full_name") or ""),
            } for assistant in placement.assistants],
            classroom_id=UUID(str(placement.room["id"])) if placement.room else None,
            room_code=str(placement.room.get("room_code") or "") if placement.room else None,
            room_name=str(placement.room.get("room_name") or "") if placement.room else None,
            day_of_week=first_key[0],
            period_number=first_key[1],
            period_count=len(placement.slots),
            start_time=_clock(first_slot.get("start_time")),
            end_time=_clock(last_slot.get("end_time")),
        ))
    for activity, slot in fixed_activity_rows:
        activity_type = str(activity.get("activity_type") or "").lower()
        generated.append(GeneratedTimetableEntry(
            section_id=UUID(str(activity["section_id"])),
            section_name=str(sections_by_id[str(activity["section_id"])].get("section_name") or ""),
            section_activity_assignment_id=UUID(str(activity["id"])),
            custom_activity_id=UUID(str(activity["custom_activity_id"])) if activity.get("custom_activity_id") else None,
            custom_activity_name=activity.get("custom_activity_name"),
            subject_name=activity.get("custom_activity_name") or {"library": "Library", "no_class": "No Class", "seminar": "Seminar"}.get(activity_type, "Section activity"),
            activity_type=activity_type,
            day_of_week=_as_int(slot.get("day_of_week")),
            period_number=_as_int(slot.get("period_number")),
            period_count=1,
            start_time=_clock(slot.get("start_time")),
            end_time=_clock(slot.get("end_time")),
        ))
    generated.sort(key=lambda row: (row.section_name, row.day_of_week, row.period_number, row.subject_code))
    return generated, selected_variables


def _candidate_signature(entries: list[GeneratedTimetableEntry]) -> tuple[tuple[Any, ...], ...]:
    return tuple(sorted((
        str(entry.section_id),
        str(entry.section_activity_assignment_id or ""),
        str(entry.subject_id or ""),
        entry.activity_type,
        entry.day_of_week,
        entry.period_number,
        entry.period_count,
        str(entry.faculty_id or ""),
        tuple(sorted(str(item.faculty_id) for item in entry.assistant_faculty)),
        str(entry.classroom_id or ""),
    ) for entry in entries))


def _candidate_signature_digest(entries: list[GeneratedTimetableEntry]) -> str:
    canonical = json.dumps(_candidate_signature(entries), separators=(",", ":"), ensure_ascii=True)
    return sha256(canonical.encode("utf-8")).hexdigest()


def _register_feedback_candidate(
    client: Client,
    generation_group_id: UUID,
    candidate_signature: str,
    entries: list[GeneratedTimetableEntry],
    feature_values: dict[str, float],
    candidate_snapshot: dict[str, Any],
) -> None:
    """Preserve real selected-candidate features for later authenticated review."""
    faculty_ids = sorted({
        faculty_id
        for entry in entries
        for faculty_id in ([str(entry.faculty_id)] if entry.faculty_id is not None else [])
        + [str(item.faculty_id) for item in entry.assistant_faculty]
    })
    try:
        client.table("timetable_generation_candidates").insert({
            "generation_group_id": str(generation_group_id),
            "candidate_signature": candidate_signature,
            "faculty_ids": faculty_ids,
            "feature_snapshot": feature_values,
            "candidate_snapshot": candidate_snapshot,
        }).execute()
    except Exception:
        raise HTTPException(
            status_code=503,
            detail="The timetable was generated, but its feedback reference could not be registered. Please retry generation.",
        ) from None


def _add_no_good_cut(model: cp_model.CpModel, selected_variables: list[Any]) -> None:
    """Exclude exactly the currently selected placement combination."""
    if selected_variables:
        model.Add(sum(selected_variables) <= len(selected_variables) - 1)


def generate_timetable_preview(
    client: Client,
    academic_year_id: UUID,
    section_ids: list[UUID],
    branch_id: UUID | None = None,
) -> TimetableGenerationResponse:
    """Solve a weekly schedule without persisting any run or entry records."""
    generation_started = monotonic()
    generation_deadline = generation_started + 20.0
    readiness = validate_timetable_inputs(client, section_ids, branch_id)
    if not readiness.ready:
        return TimetableGenerationResponse(
            status="NOT_READY",
            message="Resolve the readiness check issues before generating a timetable preview.",
            errors=readiness.errors,
            sections=len(section_ids),
            scheduled_periods=0,
            solver_seconds=0,
            generation_seconds=monotonic() - generation_started,
        )

    effective_branch_id = branch_id
    if effective_branch_id is None:
        section_rows = [row for row in _rows(client, "class_sections", "id, branch_id") if str(row.get("id")) in {str(value) for value in section_ids}]
        branch_values = {str(row.get("branch_id")) for row in section_rows}
        if len(branch_values) == 1:
            effective_branch_id = UUID(next(iter(branch_values)))
    if effective_branch_id is None:
        raise HTTPException(status_code=422, detail="A branch is required to load its configured timetable periods.")
    data = _collect_data(client, section_ids, effective_branch_id)
    input_fingerprint = _input_fingerprint(data, academic_year_id, section_ids)
    year_ids = {str(section.get("academic_year_id")) for section in data["sections"]}
    if year_ids != {str(academic_year_id)} or len(data["sections"]) != len(section_ids):
        raise HTTPException(status_code=422, detail="Every selected section must exist and belong to the selected academic year.")

    sections_by_id = {str(row["id"]): row for row in data["sections"]}
    selected_subjects: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for section in data["sections"]:
        for subject in data["subjects"]:
            if (
                subject.get("is_active") is True
                # Fixed section activities are sourced exclusively from
                # section_activity_assignments below. A legacy or curriculum
                # subject carrying one of these types must never create a
                # movable activity entry in the generated timetable.
                and str(subject.get("activity_type") or "normal").lower() == "normal"
                and str(subject.get("branch_id")) == str(section.get("branch_id"))
                and _as_int(subject.get("year_of_study"), -1) == _as_int(section.get("year_of_study"), -2)
                and _as_int(subject.get("semester_number"), -1) == _as_int(section.get("semester_number"), -2)
            ):
                selected_subjects[str(section["id"])].append(subject)

    active_faculty = {str(row["id"]): row for row in data["faculty"] if row.get("is_active") is True}
    faculty_for_subject: dict[str, list[dict[str, Any]]] = defaultdict(list)
    subjects_by_id = {str(row.get("id")): row for row in data["subjects"]}
    for assignment in data["assignments"]:
        faculty = active_faculty.get(str(assignment.get("faculty_id")))
        subject = subjects_by_id.get(str(assignment.get("subject_id")))
        if faculty and (str((subject or {}).get("activity_type") or "normal").lower() == "normal") and str((subject or {}).get("subject_type") or "").lower() != "lab":
            faculty_for_subject[str(assignment.get("subject_id"))].append(faculty)
    lab_assignments_by_offering = {
        (str(row.get("section_id")), str(row.get("subject_id"))): row
        for row in data.get("lab_assignments", [])
    }

    teaching_slots: dict[tuple[int, int], dict[str, Any]] = {}
    slots_by_id: dict[str, dict[str, Any]] = {}
    for slot in data["slots"]:
        if slot.get("is_demo") is not False:
            continue
        key = (_as_int(slot.get("day_of_week")), _as_int(slot.get("period_number")))
        if slot.get("id") is not None:
            slots_by_id[str(slot["id"])] = slot
        if slot.get("is_break") is not False or slot.get("is_enabled") is False:
            continue
        if key[0] > 0 and key[1] > 0:
            teaching_slots[key] = slot

    available: dict[str, set[tuple[int, int]]] = defaultdict(set)
    for row in data["availability"]:
        if row.get("is_available") is True:
            key = (_as_int(row.get("day_of_week")), _as_int(row.get("period_number")))
            if key in teaching_slots:
                available[str(row.get("faculty_id"))].add(key)

    fixed_activity_slots: dict[str, set[tuple[int, int]]] = defaultdict(set)
    fixed_activity_rows: list[tuple[dict[str, Any], dict[str, Any]]] = []
    for activity in data["section_activities"]:
        slot = slots_by_id.get(str(activity.get("time_slot_id")))
        if not slot or slot.get("is_break") is not False:
            continue
        section_id = str(activity.get("section_id"))
        section = sections_by_id.get(section_id)
        if not section:
            continue
        key = (_as_int(slot.get("day_of_week")), _as_int(slot.get("period_number")))
        if key not in teaching_slots:
            continue
        fixed_activity_slots[section_id].add(key)
        fixed_activity_rows.append((activity, slot))

    saved_occupancies = saved_cross_branch_occupancies(
        client, academic_year_id, effective_branch_id
    ) if effective_branch_id is not None else []

    rooms = [room for room in data["classrooms"] if room.get("is_active") is True]
    rooms_by_id = {str(room.get("id")): room for room in data["classrooms"]}
    diagnostics = _diagnostic_snapshot(
        sections_by_id,
        selected_subjects,
        active_faculty,
        faculty_for_subject,
        available,
        rooms_by_id,
        teaching_slots,
        fixed_activity_slots,
        lab_assignments_by_offering,
    )
    model = cp_model.CpModel()
    constraint_groups = {
        "section_conflicts": model.NewBoolVar("assume_section_conflicts"),
        "faculty_conflicts": model.NewBoolVar("assume_faculty_conflicts"),
        "classroom_conflicts": model.NewBoolVar("assume_classroom_conflicts"),
        "faculty_workload": model.NewBoolVar("assume_faculty_workload"),
    }
    session_assumptions: dict[tuple[str, str, int], Any] = {}
    variables: list[Any] = []
    placement_by_var: dict[int, _Placement] = {}
    section_occupancy: dict[tuple[str, tuple[int, int]], list[Any]] = defaultdict(list)
    faculty_occupancy: dict[tuple[str, tuple[int, int]], list[Any]] = defaultdict(list)
    room_occupancy: dict[tuple[str, tuple[int, int]], list[Any]] = defaultdict(list)
    faculty_load: dict[str, list[Any]] = defaultdict(list)
    no_candidate_messages: list[str] = []

    for section_id, section in sections_by_id.items():
        for subject in selected_subjects.get(section_id, []):
            subject_id = str(subject["id"])
            period_blocks = _subject_blocks(subject)
            subject_type = str(subject.get("subject_type", "")).lower()
            activity_type = str(subject.get("activity_type") or "normal").lower()
            faculty_free = activity_type in {"library", "no_class", "seminar"}
            fixed_room_id = str(section.get("fixed_classroom_id") or "")
            resolved_room_id = str(subject.get("classroom_id") or ("" if faculty_free else fixed_room_id))
            compatible_rooms = [None] if faculty_free and not resolved_room_id else [room for room in rooms if (
                str(room.get("id")) == resolved_room_id
                and (faculty_free or str(room.get("room_type", "")).lower() == ("lab" if subject_type == "lab" else "classroom"))
                and _as_int(room.get("capacity")) >= _as_int(section.get("student_count"))
            )]
            lab_assignment = lab_assignments_by_offering.get((section_id, subject_id)) if subject_type == "lab" else None
            lab_primary = active_faculty.get(str((lab_assignment or {}).get("primary_faculty_id")))
            lab_assistants = tuple(active_faculty[faculty_id] for faculty_id in (lab_assignment or {}).get("assistant_faculty_ids", []) if faculty_id in active_faculty)
            eligible_faculty = [None] if faculty_free else ([lab_primary] if lab_primary else [] if subject_type == "lab" else faculty_for_subject.get(subject_id, []))
            for block_index, block_length in enumerate(period_blocks):
                candidates: list[_Placement] = []
                saved_conflict_reasons: set[str] = set()
                for block_keys in _ordered_teaching_blocks(teaching_slots, block_length):
                    day, start_period = block_keys[0]
                    first_slot = teaching_slots[block_keys[0]]
                    if any(key in fixed_activity_slots.get(section_id, set()) for key in block_keys):
                        continue
                    candidate_interval = {
                        "day_of_week": day,
                        "start_time": teaching_slots[block_keys[0]].get("start_time"),
                        "end_time": teaching_slots[block_keys[-1]].get("end_time"),
                    }
                    for member in eligible_faculty:
                        if member is not None and not all(key in available.get(str(member["id"]), set()) for key in block_keys):
                            continue
                        if subject_type == "lab" and (not lab_assignment or len(lab_assistants) != len(lab_assignment.get("assistant_faculty_ids", [])) or not lab_assistants):
                            continue
                        if subject_type == "lab" and any(not all(key in available.get(str(assistant["id"]), set()) for key in block_keys) for assistant in lab_assistants):
                            continue
                        for room in compatible_rooms:
                            conflicts = [
                                (saved, resource)
                                for saved in saved_occupancies
                                if intervals_overlap(candidate_interval, saved)
                                for resource, matches in (
                                    ("faculty", member is not None and bool({str(member["id"]), *(str(assistant["id"]) for assistant in lab_assistants)} & set(saved.get("faculty_ids", [saved.get("faculty_id")])))),
                                    ("classroom", room is not None and saved.get("classroom_id") == str(room["id"])),
                                )
                                if matches
                            ]
                            if conflicts:
                                for saved, resource in conflicts:
                                    saved_conflict_reasons.add(
                                        f"Day {day}, periods {', '.join(str(key[1]) for key in block_keys)}: {resource} overlaps saved branch {saved.get('branch_id')} run {saved.get('run_id')} ({_clock(saved.get('start_time'))}-{_clock(saved.get('end_time'))})."
                                    )
                                continue
                            candidates.append(_Placement(section, subject, member, lab_assistants if subject_type == "lab" else (), room, block_keys))
                block_report = next((
                    report for report in diagnostics.session_blocks
                    if str(report.section_id) == section_id
                    and str(report.subject_id) == subject_id
                    and report.block_index == block_index + 1
                ), None)
                if block_report is not None:
                    block_report.candidate_count_after_saved_conflicts = len(candidates)
                    block_report.saved_cross_branch_conflicts = sorted(saved_conflict_reasons)
                if not candidates:
                    no_candidate_messages.append(
                        f"{subject.get('subject_code') or subject.get('subject_name')} for section {section.get('section_name')} block {block_index + 1} has no placement after availability, active room/type/capacity, fixed activity, and saved cross-branch resource checks."
                    )
                    continue
                session_assumption = model.NewBoolVar(f"assume_session_{section_id}_{subject_id}_{block_index + 1}")
                session_assumptions[(section_id, subject_id, block_index)] = session_assumption
                block_vars = []
                for candidate in candidates:
                    variable = model.NewBoolVar(f"place_{section_id}_{subject_id}_{block_index}_{len(variables)}")
                    variables.append(variable)
                    placement_by_var[variable.Index()] = candidate
                    block_vars.append(variable)
                    for key in candidate.slots:
                        section_occupancy[(section_id, key)].append(variable)
                        if candidate.faculty is not None:
                            faculty_occupancy[(str(candidate.faculty["id"]), key)].append(variable)
                        for assistant in candidate.assistants:
                            faculty_occupancy[(str(assistant["id"]), key)].append(variable)
                        if candidate.room is not None:
                            room_occupancy[(str(candidate.room["id"]), key)].append(variable)
                    if candidate.faculty is not None:
                        faculty_load[str(candidate.faculty["id"])].append(block_length * variable)
                    for assistant in candidate.assistants:
                        faculty_load[str(assistant["id"])].append(block_length * variable)
                model.Add(sum(block_vars) == 1).OnlyEnforceIf(session_assumption)

    if no_candidate_messages:
        return TimetableGenerationResponse(
            status="INFEASIBLE",
            message="No valid placement exists for one or more required subject sessions. " + " ".join(no_candidate_messages),
            diagnostics=diagnostics,
            sections=len(data["sections"]), scheduled_periods=0, solver_seconds=0,
            generation_seconds=monotonic() - generation_started,
        )

    model.AddAssumptions([*constraint_groups.values(), *session_assumptions.values()])

    def add_grouped_at_most_one(occupancy_groups: Any, assumption: Any) -> None:
        for occupancy in occupancy_groups.values():
            model.Add(sum(occupancy) <= 1).OnlyEnforceIf(assumption)

    add_grouped_at_most_one(section_occupancy, constraint_groups["section_conflicts"])
    add_grouped_at_most_one(faculty_occupancy, constraint_groups["faculty_conflicts"])
    add_grouped_at_most_one(room_occupancy, constraint_groups["classroom_conflicts"])
    for faculty_id, load_terms in faculty_load.items():
        maximum = _as_int(active_faculty[faculty_id].get("max_weekly_periods"), -1)
        if maximum >= 0:
            model.Add(sum(load_terms) <= maximum).OnlyEnforceIf(constraint_groups["faculty_workload"])

    solver = cp_model.CpSolver()
    solver.parameters.num_search_workers = 8
    solver_elapsed = 0.0
    valid_candidates: list[list[GeneratedTimetableEntry]] = []
    candidate_statuses: list[str] = []
    valid_candidate_signatures: set[tuple[tuple[Any, ...], ...]] = set()
    validation_failures: list[ValidationIssue] = []
    last_status: int | None = None
    while len(valid_candidates) < 8:
        remaining = generation_deadline - monotonic()
        if remaining <= 0:
            break
        solver.parameters.max_time_in_seconds = remaining
        solver_call_started = monotonic()
        status = solver.Solve(model)
        solver_elapsed += monotonic() - solver_call_started
        last_status = status
        if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            break
        generated, selected_variables = _entries_for_solution(
            solver, variables, placement_by_var, fixed_activity_rows,
            sections_by_id, teaching_slots,
        )
        candidate_errors = _validate_generated_entries(
            generated, data, sections_by_id, selected_subjects, teaching_slots,
        )
        if candidate_errors:
            validation_failures = candidate_errors
        else:
            signature = _candidate_signature(generated)
            if signature not in valid_candidate_signatures:
                valid_candidate_signatures.add(signature)
                valid_candidates.append(generated)
                candidate_statuses.append(solver.StatusName(status))
        if not selected_variables:
            break
        if monotonic() >= generation_deadline:
            break
        _add_no_good_cut(model, selected_variables)

    # Synchronous solver, validation, feature extraction and ranking calls cannot
    # be forcibly interrupted mid-operation; checkpoints bound work between calls.
    elapsed = monotonic() - generation_started
    if not valid_candidates:
        if validation_failures:
            return TimetableGenerationResponse(
                status="VALIDATION_FAILED",
                message=f"The solver found schedules, but independent validation rejected them ({len(validation_failures)} hard-constraint violation(s) in the last candidate). The preview was withheld.",
                errors=validation_failures,
                diagnostics=diagnostics,
                sections=len(data["sections"]), scheduled_periods=0,
                solver_seconds=solver_elapsed, generation_seconds=elapsed,
                input_fingerprint=input_fingerprint,
            )
        if last_status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            status = last_status if last_status is not None else cp_model.UNKNOWN
            explanation = (
                "The selected weekly requirements cannot fit without faculty, room, or section conflicts."
                if status == cp_model.INFEASIBLE
                else "CP-SAT could not find a solution within the 20-second generation time budget. Try fewer sections or review the scheduling inputs."
            )
            if status == cp_model.INFEASIBLE:
                assumption_indices = set(solver.SufficientAssumptionsForInfeasibility())
                category_labels = {
                    "section_conflicts": "Section overlap constraints",
                    "faculty_conflicts": "Faculty overlap constraints",
                    "classroom_conflicts": "Classroom overlap constraints",
                    "faculty_workload": "Faculty weekly workload limits",
                }
                core_session_keys = [
                    key for key, literal in session_assumptions.items()
                    if literal.Index() in assumption_indices
                ]
                diagnostics.conflicting_session_blocks = [
                    next(report for report in diagnostics.session_blocks
                         if (str(report.section_id), str(report.subject_id), report.block_index - 1) == key)
                    for key in core_session_keys
                ]
                diagnostics.session_pair_conflicts = _session_pair_analysis(diagnostics.conflicting_session_blocks)
                diagnostics.solver_conflict_categories = (["Required weekly sessions"] if core_session_keys else []) + [
                    category_labels[name]
                    for name, literal in constraint_groups.items()
                    if literal.Index() in assumption_indices
                ]
                if diagnostics.solver_conflict_categories:
                    diagnostics.notes.append("CP-SAT returned a sufficient infeasibility assumption core. It is not guaranteed to be a minimum conflict set.")
                    explanation = "No valid timetable fits the current inputs. Conflicting constraints: " + ", ".join(diagnostics.solver_conflict_categories) + "."
                    if diagnostics.conflicting_session_blocks:
                        block_labels = [
                            f"{block.section_name} / {block.subject_code} block {block.block_index} ({block.required_period_count} period(s))"
                            for block in diagnostics.conflicting_session_blocks
                        ]
                        explanation += " Required session blocks in the conflict core: " + "; ".join(block_labels) + "."
                else:
                    diagnostics.notes.append("CP-SAT proved infeasibility but did not return a usable assumption core; the solver-level cause is not isolated.")
                    explanation = "No valid timetable fits the current inputs. CP-SAT proved the constraints infeasible, but could not isolate a smaller conflict set. Review the listed subject placements, faculty availability, rooms, and weekly limits."
            return TimetableGenerationResponse(
                status="INFEASIBLE" if status == cp_model.INFEASIBLE else "UNKNOWN",
                message=explanation, diagnostics=diagnostics,
                sections=len(data["sections"]), scheduled_periods=0,
                solver_seconds=solver_elapsed, generation_seconds=elapsed,
            )
        return TimetableGenerationResponse(
            status="UNKNOWN",
            message="The 20-second generation time budget expired before CP-SAT returned a feasible candidate.",
            diagnostics=diagnostics, sections=len(data["sections"]),
            scheduled_periods=0, solver_seconds=solver_elapsed,
            generation_seconds=elapsed,
        )

    from app.services.timetable_quality import TimetableQualityError, rank_timetable_candidates

    try:
        selected_index, quality_metadata = rank_timetable_candidates(
            valid_candidates, data["sections"], list(teaching_slots.values()),
            deadline=generation_deadline,
        )
    except TimetableQualityError as error:
        return TimetableGenerationResponse(
            status="VALIDATION_FAILED",
            message="The solver found valid schedules, but their quality data could not be safely evaluated. The preview was withheld.",
            errors=[ValidationIssue(
                code="candidate_quality_invalid",
                message=str(error),
                severity="error",
            )],
            diagnostics=diagnostics,
            sections=len(data["sections"]),
            scheduled_periods=0,
            solver_seconds=solver_elapsed,
            generation_seconds=monotonic() - generation_started,
            input_fingerprint=input_fingerprint,
        )
    generated = valid_candidates[selected_index]
    generation_group_id = uuid4()
    candidate_signature = _candidate_signature_digest(generated)
    _register_feedback_candidate(
        client,
        generation_group_id,
        candidate_signature,
        generated,
        quality_metadata["feature_values"],
        {"entries": [entry.model_dump(mode="json") for entry in generated]},
    )
    total_periods = sum(entry.period_count for entry in generated)
    return TimetableGenerationResponse(
        status=candidate_statuses[selected_index],
        message="A valid timetable preview was generated and ranked. Nothing was saved to Supabase.",
        diagnostics=diagnostics,
        entries=generated,
        quality=quality_metadata,
        generation_group_id=generation_group_id,
        candidate_signature=candidate_signature,
        input_fingerprint=input_fingerprint,
        teaching_slots=[GeneratedTeachingSlot(day_of_week=day, slot_order=_slot_order(row), period_number=period, start_time=_clock(row.get("start_time")), end_time=_clock(row.get("end_time"))) for (day, period), row in sorted(teaching_slots.items())],
        break_slots=[
            GeneratedTeachingSlot(
                day_of_week=_as_int(slot.get("day_of_week")),
                slot_order=_slot_order(slot),
                period_number=_as_int(slot.get("period_number")) if slot.get("period_number") is not None else None,
                start_time=_clock(slot.get("start_time")),
                end_time=_clock(slot.get("end_time")),
            )
            for slot in data["slots"]
            if slot.get("is_demo") is False and slot.get("is_break") is True and slot.get("is_enabled") is not False
        ],
        sections=len(data["sections"]),
        scheduled_periods=total_periods,
        solver_seconds=solver_elapsed,
        generation_seconds=monotonic() - generation_started,
    )
