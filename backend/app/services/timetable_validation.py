"""Read and validate the data needed before timetable generation."""

from collections import defaultdict
from typing import Any
from uuid import UUID

from fastapi import HTTPException
from supabase import Client

from app.schemas.timetable import (
    TimetableValidationResponse,
    TimetableValidationSummary,
    ValidationIssue,
)
from app.services.laboratory_faculty import load_laboratory_assignments


def _rows(client: Client, table: str, columns: str = "*") -> list[dict[str, Any]]:
    try:
        result = client.table(table).select(columns).execute()
    except Exception as error:
        message = str(error)
        raise HTTPException(
            status_code=503,
            detail=f"Could not read scheduling data from '{table}'. Check its columns and the signed-in user's RLS permissions. {message}",
        ) from None
    return result.data or []


def _time_slot_rows(client: Client, errors: list[ValidationIssue], branch_id: UUID | None) -> list[dict[str, Any]]:
    columns = "id, branch_id, day_of_week, slot_order, period_number, start_time, end_time, is_break, is_enabled, is_demo"
    try:
        query = client.table("time_slots").select(columns).eq("is_demo", False)
        if branch_id is not None:
            query = query.eq("branch_id", str(branch_id))
        result = query.execute()
        return result.data or []
    except Exception as error:
        code = getattr(error, "code", None)
        message = str(error)
        if code == "42703" or ("is_demo" in message and "column" in message.lower()):
            errors.append(ValidationIssue(code="global_time_slot_demo_flag_missing", message="The global time_slots table is missing its is_demo flag, so demo slots cannot be excluded from timetable generation.", severity="error"))
            return []
        raise HTTPException(
            status_code=503,
            detail=f"Could not read time slots. Check the signed-in user's RLS permissions. {message}",
        ) from None


def validate_timetable_inputs(client: Client, requested_section_ids: list[UUID], requested_branch_id: UUID | None = None) -> TimetableValidationResponse:
    errors: list[ValidationIssue] = []
    warnings: list[ValidationIssue] = []

    section_rows = _rows(
        client,
        "class_sections",
        "id, academic_year_id, branch_id, year_of_study, semester_number, section_name, student_count, fixed_classroom_id",
    )
    selected_ids = {str(section_id) for section_id in requested_section_ids}
    sections = [row for row in section_rows if str(row.get("id")) in selected_ids]
    found_ids = {str(row.get("id")) for row in sections}
    for section_id in selected_ids - found_ids:
        errors.append(ValidationIssue(code="section_not_found", message=f"Selected section {section_id} was not found or is not visible to this administrator.", severity="error", section_id=UUID(section_id)))
    section_year_ids = {str(section.get("academic_year_id")) for section in sections if section.get("academic_year_id")}
    selected_branch_ids = {str(section.get("branch_id")) for section in sections}
    if requested_branch_id is not None:
        if found_ids != selected_ids:
            raise HTTPException(status_code=422, detail="One or more selected sections do not exist or are not visible to this administrator.")
        if selected_branch_ids != {str(requested_branch_id)}:
            raise HTTPException(status_code=422, detail="Every selected section must belong to the requested branch. Cross-branch timetable generation is not allowed.")
    elif len(selected_branch_ids) > 1:
        raise HTTPException(status_code=422, detail="Selected sections span multiple branches. Generate one branch at a time.")
    if len(section_year_ids) > 1:
        errors.append(ValidationIssue(code="mixed_academic_years", message="All selected sections must belong to the same academic year.", severity="error"))

    academic_years = _rows(client, "academic_years", "id, name, is_active")
    branches = _rows(client, "branches", "id, code, name")
    branches_by_id = {str(branch.get("id")): branch for branch in branches}
    branch_ids = set(branches_by_id)
    for section in sections:
        if str(section.get("branch_id")) not in branch_ids:
            errors.append(ValidationIssue(code="section_branch_missing", message=f"Section '{section.get('section_name', section.get('id'))}' references a branch that is missing or not visible to this administrator.", severity="error", section_id=UUID(str(section["id"]))))
    active_year_ids = {str(row.get("id")) for row in academic_years if row.get("is_active")}
    for year_id in section_year_ids:
        year = next((row for row in academic_years if str(row.get("id")) == year_id), None)
        if year is None:
            errors.append(ValidationIssue(code="academic_year_missing", message=f"Academic year {year_id} for a selected section was not found.", severity="error"))
        elif year_id not in active_year_ids:
            errors.append(ValidationIssue(code="academic_year_inactive", message=f"Academic year '{year.get('name', year_id)}' is inactive.", severity="error"))
    if len(active_year_ids) == 0:
        errors.append(ValidationIssue(code="no_active_academic_year", message="No active academic year is configured.", severity="error"))
    elif len(active_year_ids) > 1:
        warnings.append(ValidationIssue(code="multiple_active_academic_years", message="More than one academic year is active. Selected sections still need to resolve to the same active year.", severity="warning"))

    subjects = _rows(
        client,
        "subjects",
        "id, subject_code, subject_name, branch_id, year_of_study, semester_number, subject_type, activity_type, periods_per_week, consecutive_periods, is_active, classroom_id",
    )
    active_subjects_by_section: dict[str, list[dict[str, Any]]] = {}
    all_matching_subjects_by_section: dict[str, list[dict[str, Any]]] = {}
    selected_subjects: dict[str, dict[str, Any]] = {}
    for section in sections:
        section_id = str(section["id"])
        all_matching = [subject for subject in subjects
                    if str(subject.get("branch_id")) == str(section.get("branch_id"))
                    and _integer_matches(subject.get("year_of_study"), section.get("year_of_study"))
                    and _integer_matches(subject.get("semester_number"), section.get("semester_number"))]
        matching = [subject for subject in all_matching if subject.get("is_active") is True]
        all_matching_subjects_by_section[section_id] = all_matching
        active_subjects_by_section[section_id] = matching
        if not matching:
            branch_code = branches_by_id.get(str(section.get("branch_id")), {}).get("code") or str(section.get("branch_id"))
            errors.append(ValidationIssue(code="no_active_subjects", message=f"Section '{section.get('section_name', section_id)}' has no active subjects for branch {branch_code}, year {section.get('year_of_study')}, semester {section.get('semester_number')}. {len(all_matching)} matching subject record(s) exist, of which {sum(subject.get('is_active') is True for subject in all_matching)} are active.", severity="error", section_id=UUID(section_id)))
        for subject in matching:
            selected_subjects[str(subject["id"])] = subject

    assignments = _rows(client, "faculty_subjects", "faculty_id, subject_id")
    faculty_branches = _rows(client, "faculty_branches", "faculty_id, branch_id")
    eligible_pairs = {(str(row.get("faculty_id")), str(row.get("branch_id"))) for row in faculty_branches}
    faculty_rows = _rows(client, "faculty", "id, full_name, max_weekly_periods, is_active")
    faculty_by_id = {str(faculty["id"]): faculty for faculty in faculty_rows}
    lab_subject_pairs = {
        (str(section["id"]), str(subject["id"]))
        for section in sections for subject in active_subjects_by_section.get(str(section["id"]), [])
        if str(subject.get("subject_type") or "").lower() == "lab"
        and str(subject.get("activity_type") or "normal").lower() == "normal"
    }
    lab_assignment_rows = load_laboratory_assignments(client, [section_id for section_id, _ in lab_subject_pairs]) if lab_subject_pairs else []
    lab_assignments_by_offering = {
        (str(row.get("section_id")), str(row.get("subject_id"))): row
        for row in lab_assignment_rows
        if (str(row.get("section_id")), str(row.get("subject_id"))) in lab_subject_pairs
    }
    assignments_by_subject: dict[str, list[dict[str, Any]]] = defaultdict(list)
    assignments_by_faculty: dict[str, list[dict[str, Any]]] = defaultdict(list)
    relevant_assignments: list[dict[str, Any]] = []
    for assignment in assignments:
        subject_id = str(assignment.get("subject_id"))
        faculty_id = str(assignment.get("faculty_id"))
        if subject_id in selected_subjects:
            if str(selected_subjects[subject_id].get("subject_type") or "").lower() == "lab":
                continue
            relevant_assignments.append(assignment)
            assignments_by_subject[subject_id].append(assignment)
            subject = selected_subjects[subject_id]
            if (faculty_id, str(subject.get("branch_id"))) not in eligible_pairs:
                errors.append(ValidationIssue(code="faculty_branch_ineligible", message=f"Faculty member {faculty_id} is assigned to subject '{subject.get('subject_code') or subject.get('subject_name') or subject_id}' but is not eligible for its branch.", severity="error", subject_id=UUID(subject_id), faculty_id=UUID(faculty_id)))
            if faculty_id in faculty_by_id and faculty_by_id[faculty_id].get("is_active"):
                assignments_by_faculty[faculty_id].append(assignment)

    for section in sections:
        section_id = str(section["id"])
        for subject in active_subjects_by_section.get(section_id, []):
            subject_id = str(subject["id"])
            subject_label = subject.get("subject_code") or subject.get("subject_name") or subject_id
            if str(subject.get("subject_type") or "").lower() == "lab" and str(subject.get("activity_type") or "normal").lower() == "normal":
                assignment = lab_assignments_by_offering.get((section_id, subject_id))
                if not assignment:
                    errors.append(ValidationIssue(code="laboratory_faculty_assignment_missing", message=f"Laboratory subject '{subject_label}' for section '{section.get('section_name', section_id)}' needs one primary faculty member and at least one assistant.", severity="error", section_id=UUID(section_id), subject_id=UUID(subject_id)))
                    continue
                member_ids = [str(assignment.get("primary_faculty_id") or ""), *assignment.get("assistant_faculty_ids", [])]
                if not assignment.get("primary_faculty_id") or not assignment.get("assistant_faculty_ids"):
                    errors.append(ValidationIssue(code="laboratory_faculty_assignment_incomplete", message=f"Laboratory subject '{subject_label}' for section '{section.get('section_name', section_id)}' needs one primary faculty member and at least one assistant.", severity="error", section_id=UUID(section_id), subject_id=UUID(subject_id)))
                for faculty_id in member_ids:
                    faculty = faculty_by_id.get(faculty_id)
                    if not faculty or faculty.get("is_active") is not True:
                        errors.append(ValidationIssue(code="laboratory_faculty_inactive", message=f"A primary or assistant faculty member assigned to laboratory subject '{subject_label}' is missing or inactive.", severity="error", section_id=UUID(section_id), subject_id=UUID(subject_id)))
                    elif (faculty_id, str(section.get("branch_id"))) not in eligible_pairs:
                        errors.append(ValidationIssue(code="laboratory_faculty_branch_ineligible", message=f"{faculty.get('full_name') or faculty_id} is not eligible for the branch of section '{section.get('section_name', section_id)}'.", severity="error", section_id=UUID(section_id), subject_id=UUID(subject_id), faculty_id=UUID(faculty_id)))
                continue
            active_assignees = [assignment for assignment in assignments_by_subject.get(subject_id, [])
                                if faculty_by_id.get(str(assignment.get("faculty_id")), {}).get("is_active")]
            if str(subject.get("activity_type") or "normal").lower() == "normal" and not active_assignees:
                errors.append(ValidationIssue(code="subject_without_active_faculty", message=f"Subject '{subject_label}' has no active assigned faculty member.", severity="error", section_id=UUID(section_id), subject_id=UUID(subject_id)))

    availability = _rows(client, "faculty_availability", "faculty_id, day_of_week, period_number, is_available")
    effective_branch_id = requested_branch_id
    if effective_branch_id is None and len(selected_branch_ids) == 1:
        effective_branch_id = UUID(next(iter(selected_branch_ids)))
    time_slots = _time_slot_rows(client, errors, effective_branch_id)
    availability_by_faculty: dict[str, set[tuple[int, int]]] = defaultdict(set)
    teaching_slots: set[tuple[int, int]] = set()
    teaching_slot_rows: dict[tuple[int, int], dict[str, Any]] = {}
    seen_slot_orders: set[tuple[int, int]] = set()
    seen_teaching_periods: set[tuple[int, int]] = set()
    slot_orders_by_day: dict[int, set[int]] = defaultdict(set)
    new_period_model = any(slot.get("slot_order") is not None for slot in time_slots)
    for slot in time_slots:
        try:
            day = int(slot.get("day_of_week"))
            order = int(slot.get("slot_order") if slot.get("slot_order") is not None else slot.get("period_number"))
        except (TypeError, ValueError):
            errors.append(ValidationIssue(code="invalid_time_slot", message="A configured time slot has an invalid day or period number.", severity="error"))
            continue
        order_key = (day, order)
        if order_key in seen_slot_orders:
            errors.append(ValidationIssue(code="duplicate_time_slot", message=f"Day {day}, chronological slot {order} is configured more than once.", severity="error"))
        seen_slot_orders.add(order_key)
        slot_orders_by_day[day].add(order)
        if day < 1 or day > 6 or order < 1:
            errors.append(ValidationIssue(code="invalid_time_slot", message=f"Day {day}, chronological slot {order} is outside the configured weekday/slot-order range.", severity="error"))
        period_value = slot.get("period_number")
        if slot.get("is_break") is True:
            if new_period_model and period_value is not None:
                errors.append(ValidationIssue(code="invalid_time_slot", message=f"Break at day {day}, slot {order} must not have a teaching period number.", severity="error"))
        elif slot.get("is_break") is False:
            try:
                period = int(period_value)
            except (TypeError, ValueError):
                errors.append(ValidationIssue(code="invalid_time_slot", message=f"Teaching slot at day {day}, slot {order} is missing a teaching period number.", severity="error"))
                period = 0
            teaching_key = (day, period)
            if period < 1 or teaching_key in seen_teaching_periods:
                errors.append(ValidationIssue(code="invalid_time_slot", message=f"Day {day}, teaching period {period} is invalid or duplicated.", severity="error"))
            seen_teaching_periods.add(teaching_key)
            if period > 0:
                teaching_slots.add(teaching_key)
                if slot.get("is_enabled") is not False:
                    teaching_slot_rows[teaching_key] = slot
        else:
            errors.append(ValidationIssue(code="invalid_time_slot", message=f"Day {day}, chronological slot {order} has no valid break flag.", severity="error"))
        if not slot.get("start_time") or not slot.get("end_time"):
            errors.append(ValidationIssue(code="incomplete_time_slot", message=f"Day {day}, chronological slot {order} is missing a start or end time.", severity="error"))
    if new_period_model:
        for day, orders in slot_orders_by_day.items():
            if sorted(orders) != list(range(1, max(orders) + 1)):
                errors.append(ValidationIssue(code="invalid_time_slot_order", message=f"Day {day} chronological slot orders must be sequential starting at 1.", severity="error"))
    selected_branch = branches_by_id.get(str(effective_branch_id)) if effective_branch_id else None
    if selected_branch:
        branch_code = str(selected_branch.get("code") or "").upper()
        branch_name = str(selected_branch.get("name") or "").upper()
        expected_period_count = 6 if branch_code in {"CSE", "05"} or branch_name == "CSE" else (
            7 if branch_code in {"ME", "MECH", "MECHANICAL"} or "MECHANICAL" in branch_name else None
        )
        if expected_period_count is not None:
            for day in sorted(slot_orders_by_day):
                actual_period_count = sum(1 for slot_day, _period in teaching_slots if slot_day == day)
                if actual_period_count != expected_period_count:
                    errors.append(ValidationIssue(
                        code="branch_teaching_period_count",
                        message=f"Branch {selected_branch.get('code') or selected_branch.get('name')} requires exactly {expected_period_count} teaching periods on day {day}; the configured schedule has {actual_period_count}. Break blocks do not count.",
                        severity="error",
                    ))
    if not time_slots:
        errors.append(ValidationIssue(code="no_time_slots", message="No time-slot records were found. Configure working days and periods in Academic Setup, then save the schedule.", severity="error"))
    elif not teaching_slots:
        errors.append(ValidationIssue(code="no_teaching_slots", message=f"All {len(time_slots)} configured time-slot record(s) are marked as breaks. Mark at least one period as a teaching period and save the schedule.", severity="error"))

    for row in availability:
        if row.get("is_available") is not True:
            continue
        try:
            availability_by_faculty[str(row.get("faculty_id"))].add((int(row["day_of_week"]), int(row["period_number"])))
        except (KeyError, TypeError, ValueError):
            continue

    fixed_activity_rows = _rows(client, "section_activity_assignments", "id, section_id, time_slot_id, day_of_week, period_number, activity_type, custom_activity_id, custom_activity_name")
    selected_section_ids = {str(section.get("id")) for section in sections}
    time_slots_by_id = {str(slot.get("id")): slot for slot in time_slots if slot.get("id") is not None}
    fixed_activities_by_section: dict[str, set[tuple[int, int]]] = defaultdict(set)
    seen_section_slots: set[tuple[str, int, int]] = set()
    for activity in fixed_activity_rows:
        section_id = str(activity.get("section_id"))
        if section_id not in selected_section_ids:
            continue
        activity_type = str(activity.get("activity_type") or "").lower()
        if activity_type not in {"library", "no_class", "seminar"}:
            errors.append(ValidationIssue(
                code="section_activity_invalid_type",
                message=f"Section activity {activity.get('id')} has unsupported activity type '{activity_type}'. Choose Library, No Class, or Seminar.",
                severity="error", section_id=UUID(section_id),
            ))
            continue
        custom_id = activity.get("custom_activity_id")
        custom_name = str(activity.get("custom_activity_name") or "").strip()
        if (custom_id is None) != (not custom_name) or (custom_id is not None and (activity_type != "seminar" or len(custom_name) > 80)):
            errors.append(ValidationIssue(
                code="section_activity_invalid_custom_details",
                message=f"Section activity {activity.get('id')} has an invalid custom activity name or grouping ID.",
                severity="error", section_id=UUID(section_id),
            ))
            continue
        time_slot_id = str(activity.get("time_slot_id"))
        slot = time_slots_by_id.get(time_slot_id)
        if slot is None:
            errors.append(ValidationIssue(
                code="section_activity_invalid_slot",
                message=f"Section activity {activity.get('id')} refers to a missing, demo, or inaccessible time slot.",
                severity="error", section_id=UUID(section_id),
            ))
            continue
        section = next((row for row in sections if str(row.get("id")) == section_id), None)
        if slot.get("is_break") is not False:
            errors.append(ValidationIssue(
                code="section_activity_invalid_slot",
                message=f"Section activity {activity.get('id')} is assigned to a break period; choose a teaching period.",
                severity="error", section_id=UUID(section_id),
            ))
            continue
        try:
            slot_key = (int(slot["day_of_week"]), int(slot["period_number"]))
            assignment_key = (int(activity["day_of_week"]), int(activity["period_number"]))
        except (KeyError, TypeError, ValueError):
            errors.append(ValidationIssue(
                code="section_activity_invalid_slot",
                message=f"Section activity {activity.get('id')} points to a time slot with an invalid day or period.",
                severity="error", section_id=UUID(section_id),
            ))
            continue
        if slot_key != assignment_key:
            errors.append(ValidationIssue(
                code="section_activity_invalid_slot",
                message=f"Section activity {activity.get('id')} has day/period values that do not match its configured time slot.",
                severity="error", section_id=UUID(section_id),
            ))
            continue
        section_slot = (section_id, *slot_key)
        if section_slot in seen_section_slots:
            errors.append(ValidationIssue(
                code="section_activity_duplicate",
                message=f"Section '{next((row.get('section_name') for row in sections if str(row.get('id')) == section_id), section_id)}' has more than one fixed activity assigned to the same period.",
                severity="error", section_id=UUID(section_id),
            ))
        seen_section_slots.add(section_slot)
        fixed_activities_by_section[section_id].add(slot_key)

    selected_subject_occurrences: dict[str, int] = defaultdict(int)
    for section_subjects in active_subjects_by_section.values():
        for subject in section_subjects:
            selected_subject_occurrences[str(subject["id"])] += 1

    relevant_faculty_ids = {str(assignment.get("faculty_id")) for assignment in relevant_assignments
                            if str(assignment.get("faculty_id")) in faculty_by_id
                            and faculty_by_id[str(assignment.get("faculty_id"))].get("is_active")
                            and str((selected_subjects.get(str(assignment.get("subject_id"))) or {}).get("activity_type") or "normal").lower() == "normal"}
    lab_faculty_load: dict[str, int] = defaultdict(int)
    for (section_id, subject_id), assignment in lab_assignments_by_offering.items():
        subject = next((item for item in active_subjects_by_section.get(section_id, []) if str(item.get("id")) == subject_id), None)
        if not subject:
            continue
        load = int(subject.get("periods_per_week") or 0)
        for faculty_id in [str(assignment.get("primary_faculty_id") or ""), *assignment.get("assistant_faculty_ids", [])]:
            if faculty_id in faculty_by_id and faculty_by_id[faculty_id].get("is_active") is True:
                relevant_faculty_ids.add(faculty_id)
                lab_faculty_load[faculty_id] += load
    for faculty_id in relevant_faculty_ids:
        faculty = faculty_by_id[faculty_id]
        assigned_subject_ids = {str(assignment.get("subject_id")) for assignment in assignments_by_faculty.get(faculty_id, [])
                                if str((selected_subjects.get(str(assignment.get("subject_id"))) or {}).get("activity_type") or "normal").lower() == "normal"}
        weekly_load = sum(int(selected_subjects[subject_id].get("periods_per_week") or 0) * selected_subject_occurrences.get(subject_id, 0)
                          for subject_id in assigned_subject_ids if subject_id in selected_subjects
                          and str(selected_subjects[subject_id].get("periods_per_week", "")).isdigit())
        weekly_load += lab_faculty_load.get(faculty_id, 0)
        max_periods = faculty.get("max_weekly_periods")
        if max_periods is None:
            errors.append(ValidationIssue(code="faculty_limit_missing", message=f"Faculty '{faculty.get('full_name', faculty_id)}' has no maximum weekly periods configured.", severity="error", faculty_id=UUID(faculty_id)))
        else:
            try:
                weekly_limit = int(max_periods)
            except (TypeError, ValueError):
                weekly_limit = -1
            if weekly_limit < 0:
                errors.append(ValidationIssue(code="faculty_limit_invalid", message=f"Faculty '{faculty.get('full_name', faculty_id)}' has an invalid maximum weekly period limit.", severity="error", faculty_id=UUID(faculty_id)))
            elif weekly_load > weekly_limit:
                errors.append(ValidationIssue(code="faculty_weekly_limit_exceeded", message=f"Faculty '{faculty.get('full_name', faculty_id)}' is assigned {weekly_load} selected weekly periods, above the limit of {weekly_limit}.", severity="error", faculty_id=UUID(faculty_id)))
        available_count = len(availability_by_faculty.get(faculty_id, set()) & teaching_slots)
        if available_count < weekly_load:
            errors.append(ValidationIssue(code="faculty_weekly_availability_insufficient", message=f"Faculty '{faculty.get('full_name', faculty_id)}' has {available_count} explicitly available teaching slots for {weekly_load} assigned weekly periods.", severity="error", faculty_id=UUID(faculty_id)))

    classrooms = _rows(client, "classrooms", "id, room_code, room_name, room_type, capacity, is_active")
    active_rooms = [room for room in classrooms if room.get("is_active")]
    rooms_by_id = {str(room.get("id")): room for room in classrooms}
    for section in sections:
        section_id = str(section["id"])
        try:
            student_count = int(section.get("student_count") or 0)
        except (TypeError, ValueError):
            student_count = -1
        if student_count < 0:
            errors.append(ValidationIssue(code="invalid_section_size", message=f"Section '{section.get('section_name', section_id)}' has an invalid student count.", severity="error", section_id=UUID(section_id)))
            continue
        matching_subjects = active_subjects_by_section.get(section_id, [])
        requested_weekly_periods = sum(
            int(subject.get("periods_per_week") or 0)
            for subject in matching_subjects
            if str(subject.get("periods_per_week", "")).isdigit()
        )
        available_section_periods = max(0, len(teaching_slots) - len(fixed_activities_by_section.get(section_id, set())))
        if requested_weekly_periods > available_section_periods:
            fixed_count = len(fixed_activities_by_section.get(section_id, set()))
            errors.append(ValidationIssue(code="section_weekly_demand_exceeds_slots", message=f"Section '{section.get('section_name', section_id)}' needs {requested_weekly_periods} subject periods, but only {available_section_periods} of {len(teaching_slots)} teaching slots remain after {fixed_count} fixed section activity period(s).", severity="error", section_id=UUID(section_id)))
        fixed_room_id = str(section.get("fixed_classroom_id") or "")
        needs_fixed_room = any(str(subject.get("activity_type") or "normal").lower() == "normal" for subject in matching_subjects)
        if needs_fixed_room and not fixed_room_id:
            errors.append(ValidationIssue(code="fixed_classroom_missing", message=f"Section '{section.get('section_name', section_id)}' has no fixed theory classroom. Assign an active classroom under Classroom Management.", severity="error", section_id=UUID(section_id)))
        elif needs_fixed_room:
            fixed_room = rooms_by_id.get(fixed_room_id)
            if fixed_room is None:
                errors.append(ValidationIssue(code="fixed_classroom_not_found", message=f"The fixed classroom assigned to section '{section.get('section_name', section_id)}' is missing or not visible. Choose another active classroom.", severity="error", section_id=UUID(section_id)))
            elif not fixed_room.get("is_active"):
                errors.append(ValidationIssue(code="fixed_classroom_inactive", message=f"The fixed classroom {fixed_room.get('room_code') or fixed_room_id} assigned to section '{section.get('section_name', section_id)}' is inactive. Choose an active classroom.", severity="error", section_id=UUID(section_id)))
            elif str(fixed_room.get("room_type", "")).lower() != "classroom":
                errors.append(ValidationIssue(code="fixed_classroom_unsuitable", message=f"The room assigned to section '{section.get('section_name', section_id)}' is a laboratory. Assign a classroom for theory periods.", severity="error", section_id=UUID(section_id)))
            elif not _capacity_ok(fixed_room, student_count):
                errors.append(ValidationIssue(code="fixed_classroom_capacity_insufficient", message=f"Fixed classroom {fixed_room.get('room_code') or fixed_room_id} seats {fixed_room.get('capacity')}, below section '{section.get('section_name', section_id)}' student count ({student_count}). Assign a larger classroom.", severity="error", section_id=UUID(section_id)))
        for subject in matching_subjects:
            subject_id = str(subject["id"])
            subject_label = subject.get("subject_code") or subject.get("subject_name") or subject_id
            faculty_free = str(subject.get("activity_type") or "normal").lower() in {"library", "no_class", "seminar"}
            explicit_room_id = str(subject.get("classroom_id") or "")
            if faculty_free and not explicit_room_id:
                continue
            resolved_room_id = explicit_room_id if faculty_free else str(explicit_room_id or fixed_room_id)
            expected_room_type = "lab" if str(subject.get("subject_type", "")).lower() == "lab" else "classroom"
            if not resolved_room_id:
                errors.append(ValidationIssue(
                    code="resolved_classroom_missing",
                    message=f"Section '{section.get('section_name', section_id)}', subject '{subject_label}' has no classroom. Assign a subject override or the section's fixed classroom.",
                    severity="error", section_id=UUID(section_id), subject_id=UUID(subject_id),
                ))
                continue
            resolved_room = rooms_by_id.get(resolved_room_id)
            if resolved_room is None:
                errors.append(ValidationIssue(
                    code="resolved_classroom_not_found",
                    message=f"Section '{section.get('section_name', section_id)}', subject '{subject_label}' resolves to classroom {resolved_room_id}, which is missing or not visible.",
                    severity="error", section_id=UUID(section_id), subject_id=UUID(subject_id), classroom_id=UUID(resolved_room_id),
                ))
                continue
            room_label = resolved_room.get("room_code") or resolved_room_id
            if not resolved_room.get("is_active"):
                errors.append(ValidationIssue(
                    code="resolved_classroom_inactive",
                    message=f"Section '{section.get('section_name', section_id)}', subject '{subject_label}' resolves to inactive classroom {room_label}.",
                    severity="error", section_id=UUID(section_id), subject_id=UUID(subject_id), classroom_id=UUID(resolved_room_id),
                ))
            elif not faculty_free and str(resolved_room.get("room_type", "")).lower() != expected_room_type:
                expected_label = "laboratory" if expected_room_type == "lab" else "classroom"
                errors.append(ValidationIssue(
                    code="resolved_classroom_wrong_type",
                    message=f"Section '{section.get('section_name', section_id)}', subject '{subject_label}' requires a {expected_label}; resolved room {room_label} is a {resolved_room.get('room_type')}.",
                    severity="error", section_id=UUID(section_id), subject_id=UUID(subject_id), classroom_id=UUID(resolved_room_id),
                ))
            elif not _capacity_ok(resolved_room, student_count):
                errors.append(ValidationIssue(
                    code="resolved_classroom_capacity_insufficient",
                    message=f"Section '{section.get('section_name', section_id)}', subject '{subject_label}' resolves to {room_label} (capacity {resolved_room.get('capacity')}), below the section size of {student_count}.",
                    severity="error", section_id=UUID(section_id), subject_id=UUID(subject_id), classroom_id=UUID(resolved_room_id),
                ))

    for subject_id, subject in selected_subjects.items():
        subject_label = subject.get("subject_code") or subject.get("subject_name") or subject_id
        activity_type = str(subject.get("activity_type") or "normal").lower()
        faculty_free = activity_type in {"library", "no_class", "seminar"}
        if activity_type not in {"normal", "library", "no_class"}:
            errors.append(ValidationIssue(code="invalid_activity_type", message=f"Subject '{subject_label}' has unsupported activity type '{activity_type}'.", severity="error", subject_id=UUID(subject_id)))
        if not faculty_free and str(subject.get("subject_type", "")).lower() not in {"theory", "lab"}:
            errors.append(ValidationIssue(code="invalid_subject_type", message=f"Subject '{subject_label}' has an unsupported type; expected theory or lab.", severity="error", subject_id=UUID(subject_id)))
        try:
            weekly_periods = int(subject.get("periods_per_week"))
            consecutive = int(subject.get("consecutive_periods"))
        except (TypeError, ValueError):
            errors.append(ValidationIssue(code="invalid_subject_periods", message=f"Subject '{subject_label}' must have integer weekly and consecutive period requirements.", severity="error", subject_id=UUID(subject_id)))
            continue
        if weekly_periods <= 0 or consecutive <= 0 or consecutive > weekly_periods:
            errors.append(ValidationIssue(code="invalid_subject_periods", message=f"Subject '{subject_label}' requires positive weekly periods and consecutive periods no greater than its weekly total.", severity="error", subject_id=UUID(subject_id)))
            continue
        is_lab = str(subject.get("subject_type", "")).lower() == "lab"
        if faculty_free:
            continue
        if is_lab:
            for section in sections:
                section_id = str(section["id"])
                if subject not in active_subjects_by_section.get(section_id, []):
                    continue
                assignment = lab_assignments_by_offering.get((section_id, subject_id))
                if not assignment:
                    continue
                faculty_ids = [str(assignment.get("primary_faculty_id") or ""), *assignment.get("assistant_faculty_ids", [])]
                lacking = []
                for faculty_id in faculty_ids:
                    slots = availability_by_faculty.get(faculty_id, set()) & teaching_slots
                    if len(slots) < weekly_periods or not _has_consecutive_run(slots, teaching_slot_rows, consecutive):
                        lacking.append(faculty_by_id.get(faculty_id, {}).get("full_name") or faculty_id)
                if lacking:
                    errors.append(ValidationIssue(code="laboratory_faculty_availability_insufficient", message=f"Every assigned primary and assistant faculty member for laboratory subject '{subject_label}' must have enough explicitly available slots, including consecutive blocks. Availability is insufficient for: {', '.join(lacking)}.", severity="error", section_id=UUID(section_id), subject_id=UUID(subject_id)))
            continue
        eligible = []
        for assignment in assignments_by_subject.get(subject_id, []):
            faculty_id = str(assignment.get("faculty_id"))
            faculty = faculty_by_id.get(faculty_id)
            if not faculty or not faculty.get("is_active"):
                continue
            slots = availability_by_faculty.get(faculty_id, set()) & teaching_slots
            if len(slots) < weekly_periods:
                continue
            if is_lab and not _has_consecutive_run(slots, teaching_slot_rows, consecutive):
                continue
            eligible.append(faculty_id)
        if not eligible:
            errors.append(ValidationIssue(code="faculty_availability_insufficient", message=f"No active assigned faculty member has enough explicitly available teaching slots for subject '{subject_label}'. Missing availability is treated as unavailable.", severity="error", subject_id=UUID(subject_id)))

    faculty_count = len(relevant_faculty_ids)
    summary = TimetableValidationSummary(
        sections=len(sections),
        subjects=len(selected_subjects),
        faculty=faculty_count,
        classrooms=len(active_rooms),
        configured_time_slots=sum(slot.get("is_enabled") is not False for slot in time_slots),
        break_slots=sum(slot.get("is_break") is True and slot.get("is_enabled") is not False for slot in time_slots),
        available_teaching_slots=len(teaching_slots),
    )
    section_subject_matches = []
    for section in sections:
        section_id = str(section["id"])
        branch = branches_by_id.get(str(section.get("branch_id")), {})
        matching_rows = all_matching_subjects_by_section.get(section_id, [])
        def subject_summary(subject: dict[str, Any]) -> dict[str, Any]:
            return {
                "id": str(subject.get("id")),
                "subject_code": subject.get("subject_code"),
                "subject_name": subject.get("subject_name"),
                "subject_type": subject.get("subject_type"),
                "activity_type": subject.get("activity_type") or "normal",
                "periods_per_week": subject.get("periods_per_week"),
                "consecutive_periods": subject.get("consecutive_periods"),
                "is_active": bool(subject.get("is_active")),
            }
        section_subject_matches.append({
            "section_id": section_id,
            "section_name": str(section.get("section_name") or section_id),
            "branch_id": str(section.get("branch_id")) if section.get("branch_id") else None,
            "branch_code": branch.get("code"),
            "year_of_study": int(section.get("year_of_study") or 0),
            "semester_number": int(section.get("semester_number") or 0),
            "active_subjects": [subject_summary(row) for row in matching_rows if row.get("is_active") is True],
            "inactive_subjects": [subject_summary(row) for row in matching_rows if row.get("is_active") is not True],
        })
    return TimetableValidationResponse(ready=not errors, errors=errors, warnings=warnings, summary=summary, section_subject_matches=section_subject_matches)


def _capacity_ok(room: dict[str, Any], student_count: int) -> bool:
    try:
        return int(room.get("capacity") or 0) >= student_count
    except (TypeError, ValueError):
        return False


def _integer_matches(left: Any, right: Any) -> bool:
    try:
        return int(left) == int(right)
    except (TypeError, ValueError):
        return False


def _has_consecutive_run(
    available: set[tuple[int, int]],
    teaching: dict[tuple[int, int], dict[str, Any]],
    length: int,
) -> bool:
    by_day: dict[int, list[tuple[int, int]]] = defaultdict(list)
    for key in teaching:
        by_day[key[0]].append(key)
    for keys in by_day.values():
        keys.sort(key=lambda key: (
            int(teaching[key].get("slot_order") or key[1]), key[1],
        ))
        for index in range(len(keys) - length + 1):
            if all(key in available for key in keys[index:index + length]):
                return True
    return False
