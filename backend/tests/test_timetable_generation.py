import unittest
from time import monotonic, sleep
from unittest.mock import patch
from uuid import UUID

from fastapi import HTTPException
from app.schemas.timetable import CandidatePlacementDiagnostic, SaveTimetableRequest, SessionBlockDiagnostic, TimetableEditEntry, UpdateSavedTimetableRequest, ValidationIssue
from app.services.timetable_generation import _add_no_good_cut, _candidate_signature, _session_pair_analysis, _validate_generated_entries, generate_timetable_preview
from app.services.timetable_persistence import delete_saved_timetable_run, get_saved_timetable, get_saved_timetable_edit_options, list_saved_timetables, save_timetable_run, update_saved_timetable_run
from app.services.timetable_validation import validate_timetable_inputs


YEAR_ID = "9101810f-2753-4b3a-b7a4-a6863761cae2"
SECTION_ID = "cd600cef-a7ca-4dcb-971b-88c0e1d73b59"
BRANCH_ID = "272f4d18-9ff7-4dfd-9c0c-0bee998b76cb"
FACULTY_ID = "11111111-1111-4111-8111-111111111111"
THEORY_ID = "22222222-2222-4222-8222-222222222222"
LAB_ID = "33333333-3333-4333-8333-333333333333"
CLASSROOM_ID = "44444444-4444-4444-8444-444444444444"
LAB_ROOM_ID = "55555555-5555-4555-8555-555555555555"
EXTRA_SLOT_ID = "88888888-8888-4888-8888-888888888888"
FIXED_ACTIVITY_ID = "99999999-9999-4999-8999-999999999999"
SECOND_FACULTY_ID = "abababab-abab-4bab-8bab-abababababab"
ASSISTANT_FACULTY_ID = "acacacac-acac-4cac-8cac-acacacacacac"
ALT_ROOM_ID = "acacacac-acac-4cac-8cac-acacacacacac"
ALT_SUBJECT_ID = "adadadad-adad-4dad-8dad-adadadadadad"


class _Query:
    def __init__(self, data, table_name=None, query_log=None):
        self.data = data
        self.filters = []
        self.single = False
        self.table_name = table_name
        self.columns = None
        self.query_log = query_log
        self.insert_payload = None
        if query_log is not None:
            query_log.append(self)

    def select(self, columns):
        self.columns = columns
        return self

    def insert(self, payload):
        self.insert_payload = payload
        return self

    def eq(self, column, value):
        self.filters.append((column, value))
        return self

    def in_(self, column, values):
        self.filters.append((column, set(values)))
        return self

    def order(self, *_args, **_kwargs):
        return self

    def maybe_single(self):
        self.single = True
        return self

    def execute(self):
        if self.insert_payload is not None:
            self.data.append(self.insert_payload)
            return type("Response", (), {"data": [self.insert_payload]})()
        rows = [row for row in self.data if all(
            row.get(column) in value if isinstance(value, set) else row.get(column) == value
            for column, value in self.filters
        )]
        return type("Response", (), {"data": (rows[0] if rows else None) if self.single else rows})()


class _Client:
    def __init__(self, tables):
        self.tables = tables
        for slot in self.tables.get("time_slots", []):
            slot.setdefault("branch_id", BRANCH_ID)
        self.query_log = []
        self.tables.setdefault("timetable_runs", [])
        self.tables.setdefault("timetable_entries", [])
        self.tables.setdefault("timetable_generation_candidates", [])
        self.tables.setdefault("laboratory_faculty_assignments", [])
        self.tables.setdefault("laboratory_assistant_faculty", [])

    def table(self, name):
        if name == "time_slots":
            for slot in self.tables[name]:
                slot.setdefault("branch_id", BRANCH_ID)
        return _Query(self.tables[name], name, self.query_log)

    def rpc(self, name, params):
        if getattr(self, "rpc_error", None):
            raise self.rpc_error
        self.rpc_name = name
        if name == "delete_saved_timetable_run":
            run_id = params["p_run_id"]
            def execute_delete():
                self.tables["timetable_entries"][:] = [
                    row for row in self.tables["timetable_entries"] if row["timetable_run_id"] != run_id
                ]
                self.tables["timetable_runs"][:] = [row for row in self.tables["timetable_runs"] if row["id"] != run_id]
                return type("Response", (), {"data": None})()
            return type("Rpc", (), {"execute": lambda _self: execute_delete()})()
        self.rpc_payload = params["payload"]
        if name == "update_saved_timetable_run":
            run_id = params["p_run_id"]
            run = next(row for row in self.tables["timetable_runs"] if row["id"] == run_id)
            payload = params["payload"]
            run.update({
                "input_fingerprint": payload["input_fingerprint"],
                "section_snapshots": payload["section_snapshots"],
                "section_ids_snapshot": payload["section_ids"],
                "teaching_slots_snapshot": payload["teaching_slots"],
                "break_slots_snapshot": payload["break_slots"],
            })
            rows = self.tables["timetable_entries"]
            rows[:] = [row for row in rows if row["timetable_run_id"] != run_id]
            self._append_entries(run_id, payload["entries"])
            return type("Rpc", (), {"execute": lambda _self: type("Response", (), {"data": run_id})()})()
        run_id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        self.tables.setdefault("timetable_runs", []).append({
            "id": run_id,
            "academic_year_id": params["payload"]["academic_year_id"],
            "academic_year_name_snapshot": params["payload"]["academic_year_name_snapshot"],
            "created_at": "2026-12-26T10:00:00+00:00",
            "version_number": 1,
            "status": "saved",
            "input_fingerprint": params["payload"]["input_fingerprint"],
            "break_slots_snapshot": params["payload"]["break_slots"],
            "section_snapshots": params["payload"]["section_snapshots"],
            "section_ids_snapshot": params["payload"]["section_ids"],
            "teaching_slots_snapshot": params["payload"]["teaching_slots"],
            "save_request_id": params["payload"]["save_request_id"],
        })
        self._append_entries(run_id, params["payload"]["entries"])
        return type("Rpc", (), {"execute": lambda _self: type("Response", (), {"data": run_id})()})()

    def _append_entries(self, run_id, payload_entries):
        entries = self.tables.setdefault("timetable_entries", [])
        for row in payload_entries:
            entries.append({
                "id": str(UUID(int=len(entries) + 1)),
                "timetable_run_id": run_id,
                "section_id": row["section_id"],
                "subject_id": row["subject_id"],
                "faculty_id": row["faculty_id"],
                "classroom_id": row["classroom_id"],
                "day_of_week": row["day_of_week"],
                "start_period": row["period_number"],
                "duration_periods": row["period_count"],
                "entry_snapshot": row,
            })


def _fixture_client(section_name="DEMO-A"):
    return _Client({
        "class_sections": [{"id": SECTION_ID, "academic_year_id": YEAR_ID, "branch_id": BRANCH_ID, "year_of_study": 3, "semester_number": 1, "section_name": section_name, "student_count": 30, "fixed_classroom_id": None}],
        "academic_years": [{"id": YEAR_ID, "name": "2026-2027", "is_active": True}],
        "branches": [{"id": BRANCH_ID, "code": "DEMO", "name": "Demo branch"}],
        "subjects": [
            {"id": THEORY_ID, "subject_code": "T101", "subject_name": "Theory", "branch_id": BRANCH_ID, "year_of_study": 3, "semester_number": 1, "subject_type": "theory", "periods_per_week": 1, "consecutive_periods": 1, "is_active": True, "classroom_id": None},
            {"id": LAB_ID, "subject_code": "L101", "subject_name": "Lab", "branch_id": BRANCH_ID, "year_of_study": 3, "semester_number": 1, "subject_type": "lab", "periods_per_week": 2, "consecutive_periods": 2, "is_active": True, "classroom_id": LAB_ROOM_ID},
        ],
        "faculty": [
            {"id": FACULTY_ID, "full_name": "Demo Faculty", "max_weekly_periods": 3, "is_active": True},
            {"id": ASSISTANT_FACULTY_ID, "full_name": "Assistant Faculty", "max_weekly_periods": 20, "is_active": True},
        ],
        "faculty_branches": [{"faculty_id": FACULTY_ID, "branch_id": BRANCH_ID}, {"faculty_id": ASSISTANT_FACULTY_ID, "branch_id": BRANCH_ID}],
        "faculty_subjects": [{"faculty_id": FACULTY_ID, "subject_id": THEORY_ID}, {"faculty_id": FACULTY_ID, "subject_id": LAB_ID}],
        "faculty_availability": [
            *[{"faculty_id": FACULTY_ID, "day_of_week": 1, "period_number": period, "is_available": True} for period in range(1, 9)],
            *[{"faculty_id": ASSISTANT_FACULTY_ID, "day_of_week": 1, "period_number": period, "is_available": True} for period in range(1, 9)],
        ],
        "laboratory_faculty_assignments": [{"id": "77777777-7777-4777-8777-777777777777", "section_id": SECTION_ID, "subject_id": LAB_ID, "primary_faculty_id": FACULTY_ID}],
        "laboratory_assistant_faculty": [{"assignment_id": "77777777-7777-4777-8777-777777777777", "faculty_id": ASSISTANT_FACULTY_ID}],
        "section_activity_assignments": [],
        "classrooms": [
            {"id": CLASSROOM_ID, "room_code": "R1", "room_name": "Room", "room_type": "classroom", "capacity": 40, "is_active": True},
            {"id": LAB_ROOM_ID, "room_code": "L1", "room_name": "Lab", "room_type": "lab", "capacity": 40, "is_active": True},
        ],
        "time_slots": [
            {"id": f"a0000000-0000-4000-8000-00000000000{period}", "branch_id": BRANCH_ID, "day_of_week": 1, "period_number": period, "start_time": f"{8 + period:02d}:00", "end_time": f"{9 + period:02d}:00", "is_break": False, "is_demo": True}
            for period in (1, 2, 3)
        ] + [
            {"id": f"b0000000-0000-4000-8000-00000000000{period}", "branch_id": BRANCH_ID, "day_of_week": 1, "period_number": period, "start_time": f"{8 + period:02d}:00", "end_time": f"{9 + period:02d}:00", "is_break": False, "is_demo": False}
            for period in (1, 2, 3)
        ] + [{"id": "c0000000-0000-4000-8000-000000000004", "branch_id": BRANCH_ID, "day_of_week": 1, "period_number": 4, "start_time": "12:00", "end_time": "13:00", "is_break": True, "is_demo": False}],
    })


def _two_section_client():
    client = _fixture_client()
    second_section_id = "66666666-6666-4666-8666-666666666666"
    second_faculty_id = "77777777-7777-4777-8777-777777777777"
    client.tables["class_sections"][0]["fixed_classroom_id"] = CLASSROOM_ID
    client.tables["class_sections"].append({"id": second_section_id, "academic_year_id": YEAR_ID, "branch_id": BRANCH_ID, "year_of_study": 3, "semester_number": 1, "section_name": "DEMO-B", "student_count": 30, "fixed_classroom_id": CLASSROOM_ID})
    client.tables["faculty"].append({"id": second_faculty_id, "full_name": "Second Faculty", "max_weekly_periods": 3, "is_active": True})
    client.tables["faculty_branches"].append({"faculty_id": second_faculty_id, "branch_id": BRANCH_ID})
    client.tables["faculty_subjects"].extend([{"faculty_id": second_faculty_id, "subject_id": THEORY_ID}, {"faculty_id": second_faculty_id, "subject_id": LAB_ID}])
    second_assignment_id = "99999999-9999-4999-8999-999999999999"
    client.tables["laboratory_faculty_assignments"].append({"id": second_assignment_id, "section_id": second_section_id, "subject_id": LAB_ID, "primary_faculty_id": second_faculty_id})
    client.tables["laboratory_assistant_faculty"].append({"assignment_id": second_assignment_id, "faculty_id": ASSISTANT_FACULTY_ID})
    client.tables["faculty_availability"].extend([{"faculty_id": second_faculty_id, "day_of_week": 1, "period_number": period, "is_available": True} for period in (1, 2, 3)])
    client.tables["time_slots"] = [
        {"day_of_week": 1, "period_number": period, "start_time": f"{8 + period:02d}:00", "end_time": f"{9 + period:02d}:00", "is_break": False, "is_demo": False}
        for period in range(1, 7)
    ]
    for faculty in client.tables["faculty"]:
        faculty["max_weekly_periods"] = 6
        for period in range(4, 7):
            client.tables["faculty_availability"].append({"faculty_id": faculty["id"], "day_of_week": 1, "period_number": period, "is_available": True})
    return client, second_section_id


class TimetableGenerationTests(unittest.TestCase):
    def test_delete_saved_timetable_removes_selected_run_and_entries(self):
        other_id = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
        client = _Client({
            "timetable_runs": [
                {"id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "save_request_id": "save-a"},
                {"id": other_id, "save_request_id": "save-b"},
            ],
            "timetable_entries": [
                {"id": "entry-a", "timetable_run_id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"},
                {"id": "entry-b", "timetable_run_id": other_id},
            ],
        })
        delete_saved_timetable_run(client, UUID("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"))
        self.assertEqual([row["id"] for row in client.tables["timetable_runs"]], [other_id])
        self.assertEqual([row["id"] for row in client.tables["timetable_entries"]], ["entry-b"])
        self.assertEqual(client.rpc_name, "delete_saved_timetable_run")

    def test_delete_saved_timetable_reports_database_failure(self):
        client = _Client({})
        client.rpc_error = RuntimeError("database unavailable")
        with self.assertRaises(HTTPException) as caught:
            delete_saved_timetable_run(client, UUID("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"))
        self.assertEqual(caught.exception.status_code, 503)

    def test_cse_six_and_mechanical_seven_period_schedules_are_isolated_for_validation_and_generation(self):
        client = _fixture_client()
        client.tables["branches"][0].update({"code": "05", "name": "CSE"})
        mechanical_branch_id = "88888888-8888-4888-8888-888888888888"
        mechanical_section_id = "66666666-6666-4666-8666-666666666666"
        client.tables["branches"].append({"id": mechanical_branch_id, "code": "ME", "name": "Mechanical"})
        client.tables["class_sections"].append({
            "id": mechanical_section_id, "academic_year_id": YEAR_ID, "branch_id": mechanical_branch_id,
            "year_of_study": 3, "semester_number": 1, "section_name": "ME-A", "student_count": 30,
            "fixed_classroom_id": CLASSROOM_ID,
        })
        client.tables["class_sections"][0]["fixed_classroom_id"] = CLASSROOM_ID
        mechanical_subject_ids = {row["id"]: str(UUID(int=UUID(row["id"]).int + 1_000_000)) for row in client.tables["subjects"]}
        client.tables["subjects"].extend([
            {**row, "id": mechanical_subject_ids[row["id"]], "branch_id": mechanical_branch_id}
            for row in list(client.tables["subjects"])
        ])
        client.tables["faculty_branches"].append({"faculty_id": FACULTY_ID, "branch_id": mechanical_branch_id})
        client.tables["faculty_branches"].append({"faculty_id": ASSISTANT_FACULTY_ID, "branch_id": mechanical_branch_id})
        client.tables["laboratory_faculty_assignments"].append({"id": "88888888-8888-4888-8888-888888888888", "section_id": mechanical_section_id, "subject_id": mechanical_subject_ids[LAB_ID], "primary_faculty_id": FACULTY_ID})
        client.tables["laboratory_assistant_faculty"].append({"assignment_id": "88888888-8888-4888-8888-888888888888", "faculty_id": ASSISTANT_FACULTY_ID})
        client.tables["faculty_subjects"].extend([
            {"faculty_id": FACULTY_ID, "subject_id": mechanical_id}
            for mechanical_id in mechanical_subject_ids.values()
        ])
        client.tables["time_slots"] = [
            {"id": f"cse-{period}", "branch_id": BRANCH_ID, "day_of_week": 1,
             "slot_order": period, "period_number": period, "start_time": f"{8 + period:02d}:00",
             "end_time": f"{9 + period:02d}:00", "is_break": False, "is_enabled": True, "is_demo": False}
            for period in range(1, 7)
        ] + [
            {"id": f"me-{period}", "branch_id": mechanical_branch_id, "day_of_week": 1,
             "slot_order": period, "period_number": period, "start_time": f"{8 + period:02d}:00",
             "end_time": f"{9 + period:02d}:00", "is_break": False, "is_enabled": True, "is_demo": False}
            for period in range(1, 8)
        ]

        cse = validate_timetable_inputs(client, [UUID(SECTION_ID)], UUID(BRANCH_ID))
        mechanical = validate_timetable_inputs(client, [UUID(mechanical_section_id)], UUID(mechanical_branch_id))

        self.assertEqual(cse.summary.available_teaching_slots, 6)
        self.assertEqual(mechanical.summary.available_teaching_slots, 7)
        client.tables["time_slots"].append({
            "id": "77777777-7777-4777-8777-777777777777", "branch_id": BRANCH_ID,
            "day_of_week": 1, "slot_order": 7, "period_number": 7,
            "start_time": "15:00", "end_time": "16:00", "is_break": False,
            "is_enabled": True, "is_demo": False,
        })
        over_limit_cse = validate_timetable_inputs(client, [UUID(SECTION_ID)], UUID(BRANCH_ID))
        self.assertFalse(over_limit_cse.ready)
        self.assertTrue(any(issue.code == "branch_teaching_period_count" for issue in over_limit_cse.errors))
        client.tables["time_slots"].pop()
        schedule_queries = [query for query in client.query_log if query.table_name == "time_slots"]
        self.assertEqual(len(schedule_queries), 3)
        self.assertTrue(all("branch_id" in (query.columns or "") for query in schedule_queries))
        self.assertTrue(all(any(column == "branch_id" for column, _value in query.filters) for query in schedule_queries))

        cse_generation = generate_timetable_preview(client, UUID(YEAR_ID), [UUID(SECTION_ID)], UUID(BRANCH_ID))
        mechanical_generation = generate_timetable_preview(client, UUID(YEAR_ID), [UUID(mechanical_section_id)], UUID(mechanical_branch_id))
        self.assertIn(cse_generation.status, {"OPTIMAL", "FEASIBLE"})
        self.assertIn(mechanical_generation.status, {"OPTIMAL", "FEASIBLE"})
        self.assertLessEqual(max(entry.period_number for entry in cse_generation.entries), 6)
        self.assertLessEqual(max(entry.period_number for entry in mechanical_generation.entries), 7)

    def _saved_edit_case(self, include_fixed=False):
        client = _fixture_client()
        client.tables["class_sections"][0]["fixed_classroom_id"] = CLASSROOM_ID
        if include_fixed:
            activity_slot_id = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
            client.tables["time_slots"].append({
                "id": activity_slot_id, "day_of_week": 2, "period_number": 1,
                "start_time": "09:00", "end_time": "10:00", "is_break": False, "is_demo": False,
            })
            client.tables["section_activity_assignments"] = [{
                "id": FIXED_ACTIVITY_ID, "section_id": SECTION_ID, "time_slot_id": activity_slot_id,
                "day_of_week": 2, "period_number": 1, "activity_type": "library",
            }]
        preview = generate_timetable_preview(client, UUID(YEAR_ID), [UUID(SECTION_ID)])
        request = SaveTimetableRequest(
            save_request_id=UUID("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"),
            branch_id=UUID(BRANCH_ID),
            academic_year_id=UUID(YEAR_ID), section_ids=[UUID(SECTION_ID)],
            input_fingerprint=preview.input_fingerprint, entries=preview.entries,
        )
        saved = save_timetable_run(client, request)
        return client, saved

    @staticmethod
    def _edit_request(entries):
        return UpdateSavedTimetableRequest(branch_id=UUID(BRANCH_ID), entries=[TimetableEditEntry(
            section_id=entry.section_id,
            section_activity_assignment_id=entry.section_activity_assignment_id,
            subject_id=entry.subject_id,
            faculty_id=entry.faculty_id,
            classroom_id=entry.classroom_id,
            day_of_week=entry.day_of_week,
            period_number=entry.period_number,
            period_count=entry.period_count,
        ) for entry in entries])

    def test_valid_preview_saves_current_ids_names_entries_and_break_snapshot(self):
        client = _fixture_client()
        client.tables["class_sections"][0]["fixed_classroom_id"] = CLASSROOM_ID
        preview = generate_timetable_preview(client, UUID(YEAR_ID), [UUID(SECTION_ID)])
        request = SaveTimetableRequest(
            save_request_id=UUID("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"),
            branch_id=UUID(BRANCH_ID),
            academic_year_id=UUID(YEAR_ID),
            section_ids=[UUID(SECTION_ID)],
            input_fingerprint=preview.input_fingerprint,
            entries=preview.entries,
        )

        saved = save_timetable_run(client, request)

        self.assertEqual(client.rpc_name, "save_timetable_run")
        self.assertEqual(saved.version_number, 1)
        self.assertEqual(saved.entries, preview.entries)
        self.assertEqual(saved.sections[0].section_id, UUID(SECTION_ID))
        self.assertEqual(saved.break_slots[0].period_number, 4)
        self.assertEqual(len(saved.teaching_slots), 3)
        theory_payload = next(row for row in client.rpc_payload["entries"] if row["subject_id"] == THEORY_ID)
        self.assertEqual(theory_payload["faculty_id"], FACULTY_ID)
        self.assertEqual(theory_payload["classroom_id"], CLASSROOM_ID)
        self.assertEqual(theory_payload["subject_name"], "Theory")

        reopened = get_saved_timetable(client, saved.id, UUID(BRANCH_ID))
        self.assertEqual(reopened.entries, saved.entries)
        self.assertEqual(reopened.sections, saved.sections)
        self.assertEqual(reopened.break_slots, saved.break_slots)
        self.assertEqual(reopened.entries[0].section_id, UUID(SECTION_ID))

    def test_save_preserves_faculty_free_activity_and_normal_subject_rows(self):
        client = _fixture_client()
        client.tables["class_sections"][0]["fixed_classroom_id"] = CLASSROOM_ID
        activity_slot_id = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
        client.tables["time_slots"].append({
            "id": activity_slot_id, "day_of_week": 2, "period_number": 1,
            "start_time": "09:00", "end_time": "10:00", "is_break": False, "is_demo": False,
        })
        client.tables["section_activity_assignments"] = [{
            "id": FIXED_ACTIVITY_ID, "section_id": SECTION_ID, "time_slot_id": activity_slot_id,
            "day_of_week": 2, "period_number": 1, "activity_type": "library",
        }]
        preview = generate_timetable_preview(client, UUID(YEAR_ID), [UUID(SECTION_ID)])
        request = SaveTimetableRequest(
            save_request_id=UUID("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"),
            branch_id=UUID(BRANCH_ID),
            academic_year_id=UUID(YEAR_ID),
            section_ids=[UUID(SECTION_ID)],
            input_fingerprint=preview.input_fingerprint,
            entries=preview.entries,
        )

        saved = save_timetable_run(client, request)
        saved_library = next(entry for entry in saved.entries if entry.activity_type == "library")
        library_row = next(row for row in client.tables["timetable_entries"] if row["entry_snapshot"]["activity_type"] == "library")
        saved_normal = next(entry for entry in saved.entries if entry.activity_type == "normal")
        normal_row = next(row for row in client.tables["timetable_entries"] if row["entry_snapshot"]["activity_type"] == "normal")

        self.assertIsNone(library_row["subject_id"])
        self.assertIsNone(library_row["faculty_id"])
        self.assertIsNone(library_row["classroom_id"])
        self.assertEqual(library_row["entry_snapshot"]["section_activity_assignment_id"], FIXED_ACTIVITY_ID)
        self.assertEqual(saved_library.section_activity_assignment_id, UUID(FIXED_ACTIVITY_ID))
        self.assertIsNotNone(normal_row["subject_id"])
        self.assertIsNotNone(normal_row["faculty_id"])
        self.assertIsNotNone(normal_row["classroom_id"])
        self.assertEqual(saved_normal.subject_id, UUID(normal_row["entry_snapshot"]["subject_id"]))
        self.assertEqual(library_row["start_period"], saved_library.period_number)
        self.assertEqual(library_row["duration_periods"], saved_library.period_count)

    def test_saved_edit_options_are_scoped_to_the_existing_run(self):
        client, saved = self._saved_edit_case()

        options = get_saved_timetable_edit_options(client, saved.id, UUID(BRANCH_ID))

        self.assertEqual({section["id"] for section in options["sections"]}, {SECTION_ID})
        self.assertEqual({subject["id"] for subject in options["subjects"]}, {THEORY_ID, LAB_ID})
        self.assertEqual({faculty["id"] for faculty in options["faculty"]}, {FACULTY_ID, ASSISTANT_FACULTY_ID})
        self.assertIn(CLASSROOM_ID, {room["id"] for room in options["classrooms"]})
        self.assertTrue(options["teaching_slots"])

    def test_update_changes_existing_run_and_resolves_subject_faculty_room_and_placement(self):
        client, saved = self._saved_edit_case()
        client.tables["time_slots"].append({
            "id": "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", "day_of_week": 2, "period_number": 1,
            "start_time": "09:00", "end_time": "10:00", "is_break": False, "is_demo": False,
        })
        client.tables["subjects"] = [
            {**client.tables["subjects"][0], "id": ALT_SUBJECT_ID, "subject_code": "T102", "subject_name": "Updated Theory", "classroom_id": ALT_ROOM_ID},
            client.tables["subjects"][1],
        ]
        client.tables["faculty_subjects"] = [
            {"faculty_id": FACULTY_ID, "subject_id": ALT_SUBJECT_ID},
            {"faculty_id": FACULTY_ID, "subject_id": LAB_ID},
            {"faculty_id": SECOND_FACULTY_ID, "subject_id": ALT_SUBJECT_ID},
        ]
        client.tables["faculty"].append({"id": SECOND_FACULTY_ID, "full_name": "Updated Faculty", "max_weekly_periods": 3, "is_active": True})
        client.tables["faculty_branches"].append({"faculty_id": SECOND_FACULTY_ID, "branch_id": BRANCH_ID})
        client.tables["faculty_availability"].append({"faculty_id": SECOND_FACULTY_ID, "day_of_week": 2, "period_number": 1, "is_available": True})
        client.tables["classrooms"].append({"id": ALT_ROOM_ID, "room_code": "R2", "room_name": "Updated Room", "room_type": "classroom", "capacity": 40, "is_active": True})
        client.tables["classroom_assignments"] = []
        entries = list(saved.entries)
        theory_index = next(index for index, entry in enumerate(entries) if entry.subject_id == UUID(THEORY_ID))
        old_theory = entries[theory_index]
        entries[theory_index] = old_theory.model_copy(update={
            "subject_id": UUID(ALT_SUBJECT_ID), "faculty_id": UUID(SECOND_FACULTY_ID),
            "classroom_id": UUID(ALT_ROOM_ID), "day_of_week": 2, "period_number": 1,
        })

        original_created_at = client.tables["timetable_runs"][0]["created_at"]
        original_generation_method = client.tables["timetable_runs"][0].get("generation_method", "ortools")
        updated = update_saved_timetable_run(client, saved.id, self._edit_request(entries))

        self.assertEqual(updated.id, saved.id)
        self.assertEqual(len(client.tables["timetable_runs"]), 1)
        changed = next(entry for entry in updated.entries if entry.subject_id == UUID(ALT_SUBJECT_ID))
        self.assertEqual(changed.subject_name, "Updated Theory")
        self.assertEqual(changed.faculty_name, "Updated Faculty")
        self.assertEqual(changed.room_name, "Updated Room")
        self.assertEqual((changed.day_of_week, changed.period_number, changed.period_count), (2, 1, old_theory.period_count))
        self.assertEqual(client.tables["timetable_runs"][0]["created_at"], original_created_at)
        self.assertEqual(client.tables["timetable_runs"][0].get("generation_method", "ortools"), original_generation_method)
        self.assertEqual(client.rpc_name, "update_saved_timetable_run")

    def test_update_rejects_invalid_faculty_and_preserves_original_entries(self):
        client, saved = self._saved_edit_case()
        original_rows = [dict(row) for row in client.tables["timetable_entries"]]
        entries = list(saved.entries)
        theory_index = next(index for index, entry in enumerate(entries) if entry.subject_id == UUID(THEORY_ID))
        entries[theory_index] = entries[theory_index].model_copy(update={"faculty_id": UUID(SECOND_FACULTY_ID)})

        with self.assertRaises(HTTPException) as caught:
            update_saved_timetable_run(client, saved.id, self._edit_request(entries))

        self.assertEqual(caught.exception.status_code, 422)
        self.assertIn("faculty", caught.exception.detail.lower())
        self.assertEqual(client.tables["timetable_entries"], original_rows)
        self.assertEqual(client.rpc_name, "save_timetable_run")

        entries = list(saved.entries)
        theory_index = next(index for index, entry in enumerate(entries) if entry.subject_id == UUID(THEORY_ID))
        entries[theory_index] = entries[theory_index].model_copy(update={"classroom_id": UUID(SECOND_FACULTY_ID)})
        with self.assertRaises(HTTPException) as bad_room:
            update_saved_timetable_run(client, saved.id, self._edit_request(entries))
        self.assertEqual(bad_room.exception.status_code, 422)
        self.assertTrue(any(word in bad_room.exception.detail.lower() for word in ("classroom", "room")))
        self.assertEqual(client.tables["timetable_entries"], original_rows)

    def test_update_rejects_classroom_conflicts_before_rpc(self):
        client, saved = self._saved_edit_case()
        entries = list(saved.entries)
        theory_index = next(index for index, entry in enumerate(entries) if entry.subject_id == UUID(THEORY_ID))
        lab = next(entry for entry in entries if entry.subject_id == UUID(LAB_ID))
        entries[theory_index] = entries[theory_index].model_copy(update={
            "day_of_week": lab.day_of_week, "period_number": lab.period_number, "classroom_id": lab.classroom_id,
        })

        with self.assertRaises(HTTPException) as caught:
            update_saved_timetable_run(client, saved.id, self._edit_request(entries))

        self.assertEqual(caught.exception.status_code, 422)
        self.assertIn("multiple assignments", caught.exception.detail.lower())
        self.assertIn("faculty demo faculty has multiple classes", caught.exception.detail.lower())
        self.assertIn("classroom l1 is double-booked", caught.exception.detail.lower())
        self.assertFalse(hasattr(client, "rpc_name") and client.rpc_name == "update_saved_timetable_run")

    def test_update_rejects_missing_or_modified_fixed_activity_and_preserves_run(self):
        client, saved = self._saved_edit_case(include_fixed=True)
        original_rows = [dict(row) for row in client.tables["timetable_entries"]]
        without_fixed = [entry for entry in saved.entries if entry.activity_type == "normal"]

        with self.assertRaises(HTTPException) as missing:
            update_saved_timetable_run(client, saved.id, self._edit_request(without_fixed))
        self.assertEqual(missing.exception.status_code, 422)
        self.assertIn("Fixed activities", missing.exception.detail)

        edited = list(saved.entries)
        fixed_index = next(index for index, entry in enumerate(edited) if entry.activity_type == "library")
        edited[fixed_index] = edited[fixed_index].model_copy(update={"period_number": 2})
        with self.assertRaises(HTTPException) as altered:
            update_saved_timetable_run(client, saved.id, self._edit_request(edited))
        self.assertEqual(altered.exception.status_code, 422)
        self.assertIn("cannot be moved", altered.exception.detail)

        duplicated = list(saved.entries) + [saved.entries[fixed_index]]
        with self.assertRaises(HTTPException) as duplicate:
            update_saved_timetable_run(client, saved.id, self._edit_request(duplicated))
        self.assertEqual(duplicate.exception.status_code, 422)
        self.assertIn("duplicated", duplicate.exception.detail)
        self.assertEqual(client.tables["timetable_entries"], original_rows)

    def test_successful_update_keeps_fixed_activity_assignment_unchanged(self):
        client, saved = self._saved_edit_case(include_fixed=True)
        updated = update_saved_timetable_run(client, saved.id, self._edit_request(list(saved.entries)))

        fixed = next(entry for entry in updated.entries if entry.activity_type == "library")
        self.assertEqual(fixed.section_activity_assignment_id, UUID(FIXED_ACTIVITY_ID))
        self.assertEqual((fixed.day_of_week, fixed.period_number, fixed.period_count), (2, 1, 1))
        self.assertIsNone(fixed.subject_id)
        self.assertIsNone(fixed.faculty_id)
        self.assertIsNone(fixed.classroom_id)
        self.assertEqual(len(client.tables["timetable_runs"]), 1)

    def test_rpc_failure_does_not_change_saved_timetable_in_service(self):
        client, saved = self._saved_edit_case()
        original_rows = [dict(row) for row in client.tables["timetable_entries"]]
        original_run = dict(client.tables["timetable_runs"][0])
        client.rpc_error = RuntimeError("simulated update RPC failure")

        with self.assertRaises(HTTPException):
            update_saved_timetable_run(client, saved.id, self._edit_request(list(saved.entries)))

        self.assertEqual(client.tables["timetable_entries"], original_rows)
        self.assertEqual(client.tables["timetable_runs"][0], original_run)

    def test_stale_preview_is_rejected_before_database_save(self):
        client = _fixture_client()
        client.tables["class_sections"][0]["fixed_classroom_id"] = CLASSROOM_ID
        preview = generate_timetable_preview(client, UUID(YEAR_ID), [UUID(SECTION_ID)])
        request = SaveTimetableRequest(
            save_request_id=UUID("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"),
            branch_id=UUID(BRANCH_ID),
            academic_year_id=UUID(YEAR_ID),
            section_ids=[UUID(SECTION_ID)],
            input_fingerprint=preview.input_fingerprint,
            entries=preview.entries,
        )
        client.tables["faculty"][0]["full_name"] = "Changed after preview"

        with self.assertRaises(HTTPException) as caught:
            save_timetable_run(client, request)

        self.assertEqual(caught.exception.status_code, 409)
        self.assertIn("outdated", caught.exception.detail)
        self.assertFalse(hasattr(client, "rpc_name"))

    def test_incomplete_preview_is_rejected_before_database_save(self):
        client = _fixture_client()
        client.tables["class_sections"][0]["fixed_classroom_id"] = CLASSROOM_ID
        preview = generate_timetable_preview(client, UUID(YEAR_ID), [UUID(SECTION_ID)])
        request = SaveTimetableRequest(
            save_request_id=UUID("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"),
            branch_id=UUID(BRANCH_ID),
            academic_year_id=UUID(YEAR_ID),
            section_ids=[UUID(SECTION_ID)],
            input_fingerprint=preview.input_fingerprint,
            entries=preview.entries[:1],
        )

        with self.assertRaises(HTTPException) as caught:
            save_timetable_run(client, request)

        self.assertEqual(caught.exception.status_code, 422)
        self.assertIn("final validation", caught.exception.detail)
        self.assertFalse(hasattr(client, "rpc_name"))

    def test_database_rpc_error_is_returned_instead_of_generic_save_failure(self):
        client = _fixture_client()
        client.tables["class_sections"][0]["fixed_classroom_id"] = CLASSROOM_ID
        preview = generate_timetable_preview(client, UUID(YEAR_ID), [UUID(SECTION_ID)])
        request = SaveTimetableRequest(
            save_request_id=UUID("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"),
            branch_id=UUID(BRANCH_ID),
            academic_year_id=UUID(YEAR_ID),
            section_ids=[UUID(SECTION_ID)],
            input_fingerprint=preview.input_fingerprint,
            entries=preview.entries,
        )
        client.rpc_error = RuntimeError("PGRST202: Could not find the function public.save_timetable_run(payload) in the schema cache")

        with self.assertRaises(HTTPException) as caught:
            save_timetable_run(client, request)

        self.assertEqual(caught.exception.status_code, 503)
        self.assertIn("PGRST202", caught.exception.detail)
        self.assertIn("save_timetable_run", caught.exception.detail)

    def test_post_generation_validation_withholds_invalid_preview(self):
        client = _fixture_client()
        client.tables["class_sections"][0]["fixed_classroom_id"] = CLASSROOM_ID
        validation_issue = ValidationIssue(
            code="generated_faculty_conflict",
            message="Faculty Demo Faculty has multiple classes on day 1, period 1.",
            severity="error",
            faculty_id=UUID(FACULTY_ID),
        )

        with patch("app.services.timetable_generation._validate_generated_entries", return_value=[validation_issue]):
            result = generate_timetable_preview(client, UUID(YEAR_ID), [UUID(SECTION_ID)])

        self.assertEqual(result.status, "VALIDATION_FAILED")
        self.assertEqual(result.entries, [])
        self.assertIn("preview was withheld", result.message)
        self.assertEqual(result.errors[0].code, "generated_faculty_conflict")

    def test_next_preview_uses_current_subject_faculty_and_classroom_names(self):
        client = _fixture_client()
        client.tables["class_sections"][0]["fixed_classroom_id"] = CLASSROOM_ID
        client.tables["subjects"][0]["subject_name"] = "Updated Database Systems"
        client.tables["faculty"][0]["full_name"] = "Updated Faculty Name"
        client.tables["classrooms"][0]["room_name"] = "Updated Theory Room"

        result = generate_timetable_preview(client, UUID(YEAR_ID), [UUID(SECTION_ID)])

        self.assertIn(result.status, {"OPTIMAL", "FEASIBLE"})
        theory = next(entry for entry in result.entries if entry.subject_id == UUID(THEORY_ID))
        self.assertEqual(theory.subject_name, "Updated Database Systems")
        self.assertEqual(theory.faculty_name, "Updated Faculty Name")
        self.assertEqual(theory.room_name, "Updated Theory Room")
        self.assertEqual(theory.subject_id, UUID(THEORY_ID))
        self.assertEqual(theory.faculty_id, UUID(FACULTY_ID))
        self.assertEqual(theory.classroom_id, UUID(CLASSROOM_ID))

    def test_break_slots_are_display_data_not_schedulable_teaching_periods(self):
        client = _fixture_client()
        client.tables["class_sections"][0]["fixed_classroom_id"] = CLASSROOM_ID

        result = generate_timetable_preview(client, UUID(YEAR_ID), [UUID(SECTION_ID)])

        self.assertIn(result.status, {"OPTIMAL", "FEASIBLE"})
        self.assertIn((1, 4), {(slot.day_of_week, slot.period_number) for slot in result.break_slots})
        self.assertNotIn((1, 4), {(slot.day_of_week, slot.period_number) for slot in result.teaching_slots})
        self.assertEqual(result.scheduled_periods, 3)

    def test_disabled_saturday_break_shifts_snapshot_without_becoming_a_break(self):
        client = _fixture_client()
        client.tables["class_sections"][0]["fixed_classroom_id"] = CLASSROOM_ID
        for slot in client.tables["time_slots"]:
            if slot.get("is_demo") is False and slot.get("day_of_week") == 1:
                slot["slot_order"] = 4 if slot.get("is_break") else slot["period_number"]
                if slot.get("is_break"):
                    slot["period_number"] = None
        client.tables["time_slots"].extend([
            {"id": "e0000000-0000-4000-8000-000000000001", "day_of_week": 6, "slot_order": 1, "period_number": 1, "start_time": "09:00", "end_time": "10:00", "is_break": False, "is_enabled": True, "is_demo": False},
            {"id": "e0000000-0000-4000-8000-000000000002", "day_of_week": 6, "slot_order": 2, "period_number": 2, "start_time": "10:00", "end_time": "11:30", "is_break": False, "is_enabled": True, "is_demo": False},
            {"id": "e0000000-0000-4000-8000-000000000003", "day_of_week": 6, "slot_order": 3, "period_number": None, "start_time": "11:30", "end_time": "11:45", "is_break": True, "is_enabled": False, "is_demo": False},
            {"id": "e0000000-0000-4000-8000-000000000004", "day_of_week": 6, "slot_order": 4, "period_number": 3, "start_time": "11:30", "end_time": "12:30", "is_break": False, "is_enabled": True, "is_demo": False},
        ])
        client.tables["faculty_availability"].append({
            "faculty_id": FACULTY_ID, "day_of_week": 6, "period_number": 3, "is_available": True,
        })
        client.tables["section_activity_assignments"].append({
            "id": FIXED_ACTIVITY_ID, "section_id": SECTION_ID,
            "time_slot_id": "e0000000-0000-4000-8000-000000000004",
            "day_of_week": 6, "period_number": 3, "activity_type": "library",
        })

        preview = generate_timetable_preview(client, UUID(YEAR_ID), [UUID(SECTION_ID)])

        saturday_period_three = next(slot for slot in preview.teaching_slots if slot.day_of_week == 6 and slot.period_number == 3)
        self.assertEqual((saturday_period_three.start_time, saturday_period_three.end_time), ("11:30", "12:30"))
        self.assertFalse(any(slot.day_of_week == 6 for slot in preview.break_slots))
        self.assertTrue(any(entry.day_of_week == 6 and entry.period_number == 3 and entry.activity_type == "library" for entry in preview.entries))
        request = SaveTimetableRequest(
            save_request_id=UUID("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"),
            branch_id=UUID(BRANCH_ID), academic_year_id=UUID(YEAR_ID),
            section_ids=[UUID(SECTION_ID)], input_fingerprint=preview.input_fingerprint,
            entries=preview.entries,
        )
        saved = save_timetable_run(client, request)
        reopened = get_saved_timetable(client, saved.id, UUID(BRANCH_ID))
        edit_options = get_saved_timetable_edit_options(client, saved.id, UUID(BRANCH_ID))
        updated = update_saved_timetable_run(client, saved.id, self._edit_request(list(reopened.entries)))
        self.assertTrue(any(slot.day_of_week == 6 and slot.period_number == 3 and slot.start_time == "11:30" for slot in reopened.teaching_slots))
        self.assertFalse(any(slot.day_of_week == 6 for slot in reopened.break_slots))
        self.assertTrue(any(slot["day_of_week"] == 6 and slot["period_number"] == 3 and slot["start_time"] == "11:30" for slot in edit_options["teaching_slots"]))
        self.assertFalse(any(slot["day_of_week"] == 6 for slot in edit_options["break_slots"]))
        self.assertTrue(any(slot.day_of_week == 6 and slot.period_number == 3 and slot.start_time == "11:30" for slot in updated.teaching_slots))
        self.assertFalse(any(slot.day_of_week == 6 for slot in updated.break_slots))

    def test_deleted_section_activity_is_absent_from_regenerated_preview(self):
        client = _fixture_client()
        client.tables["class_sections"][0]["fixed_classroom_id"] = CLASSROOM_ID
        friday_slot_id = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
        client.tables["time_slots"].append({
            "id": friday_slot_id, "day_of_week": 5, "period_number": 4,
            "start_time": "11:45", "end_time": "12:45", "is_break": False, "is_demo": False,
        })
        client.tables["section_activity_assignments"] = [{
            "id": FIXED_ACTIVITY_ID, "section_id": SECTION_ID,
            "time_slot_id": friday_slot_id, "day_of_week": 5, "period_number": 4,
            "activity_type": "no_class",
        }]

        first_preview = generate_timetable_preview(client, UUID(YEAR_ID), [UUID(SECTION_ID)])
        self.assertTrue(any(
            entry.activity_type == "no_class" and entry.day_of_week == 5 and entry.period_number == 4
            for entry in first_preview.entries
        ))

        # Match the production delete predicate: remove only the selected assignment ID.
        client.tables["section_activity_assignments"] = [
            row for row in client.tables["section_activity_assignments"] if row["id"] != FIXED_ACTIVITY_ID
        ]
        regenerated_preview = generate_timetable_preview(client, UUID(YEAR_ID), [UUID(SECTION_ID)])

        self.assertFalse(any(
            entry.activity_type == "no_class" and entry.day_of_week == 5 and entry.period_number == 4
            for entry in regenerated_preview.entries
        ))

    def test_custom_section_activity_name_is_preserved_and_blocks_its_section_slot(self):
        client = _fixture_client()
        client.tables["class_sections"][0]["fixed_classroom_id"] = CLASSROOM_ID
        activity_slot_id = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
        client.tables["time_slots"].append({
            "id": activity_slot_id, "day_of_week": 2, "period_number": 1,
            "start_time": "09:00", "end_time": "10:00", "is_break": False, "is_demo": False,
        })
        client.tables["section_activity_assignments"] = [{
            "id": FIXED_ACTIVITY_ID, "section_id": SECTION_ID, "time_slot_id": activity_slot_id,
            "day_of_week": 2, "period_number": 1, "activity_type": "seminar",
            "custom_activity_id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            "custom_activity_name": "Project Review",
        }]

        preview = generate_timetable_preview(client, UUID(YEAR_ID), [UUID(SECTION_ID)])

        custom = next(entry for entry in preview.entries if entry.custom_activity_id)
        self.assertEqual(custom.custom_activity_name, "Project Review")
        self.assertEqual(custom.subject_name, "Project Review")
        self.assertEqual((custom.day_of_week, custom.period_number), (2, 1))

    def test_saved_timetable_edit_preserves_custom_activity_identity_and_name(self):
        client = _fixture_client()
        client.tables["class_sections"][0]["fixed_classroom_id"] = CLASSROOM_ID
        activity_slot_id = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
        custom_activity_id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        client.tables["time_slots"].append({
            "id": activity_slot_id, "day_of_week": 2, "period_number": 1,
            "start_time": "09:00", "end_time": "10:00", "is_break": False, "is_demo": False,
        })
        client.tables["section_activity_assignments"] = [{
            "id": FIXED_ACTIVITY_ID, "section_id": SECTION_ID, "time_slot_id": activity_slot_id,
            "day_of_week": 2, "period_number": 1, "activity_type": "seminar",
            "custom_activity_id": custom_activity_id, "custom_activity_name": "Workshop",
        }]
        preview = generate_timetable_preview(client, UUID(YEAR_ID), [UUID(SECTION_ID)])
        saved = save_timetable_run(client, SaveTimetableRequest(
            save_request_id=UUID("cccccccc-cccc-4ccc-8ccc-cccccccccccc"),
            branch_id=UUID(BRANCH_ID), academic_year_id=UUID(YEAR_ID),
            section_ids=[UUID(SECTION_ID)], input_fingerprint=preview.input_fingerprint,
            entries=preview.entries,
        ))

        updated = update_saved_timetable_run(client, saved.id, self._edit_request(list(saved.entries)))

        custom = next(entry for entry in updated.entries if entry.custom_activity_id)
        self.assertEqual(str(custom.custom_activity_id), custom_activity_id)
        self.assertEqual(custom.custom_activity_name, "Workshop")
        self.assertEqual(custom.subject_name, "Workshop")

    def test_unassigned_friday_period_four_never_becomes_no_class(self):
        client = _fixture_client()
        client.tables["class_sections"][0]["fixed_classroom_id"] = CLASSROOM_ID
        client.tables["subjects"].append({
            "id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "subject_code": "LEGACY-NC",
            "subject_name": "Legacy No Class", "branch_id": BRANCH_ID, "year_of_study": 3,
            "semester_number": 1, "subject_type": "theory", "activity_type": "no_class",
            "periods_per_week": 1, "consecutive_periods": 1, "is_active": True, "classroom_id": None,
        })
        friday_slot_id = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
        client.tables["time_slots"].append({
            "id": friday_slot_id, "day_of_week": 5,
            "period_number": 4, "start_time": "11:45", "end_time": "12:45",
            "is_break": False, "is_demo": False,
        })
        client.tables["section_activity_assignments"] = [{
            "id": FIXED_ACTIVITY_ID, "section_id": "66666666-6666-4666-8666-666666666666",
            "time_slot_id": friday_slot_id, "day_of_week": 5, "period_number": 4,
            "activity_type": "no_class",
        }]

        result = generate_timetable_preview(client, UUID(YEAR_ID), [UUID(SECTION_ID)])

        self.assertIn(result.status, {"OPTIMAL", "FEASIBLE"})
        self.assertFalse(any(
            entry.activity_type == "no_class" and entry.day_of_week == 5 and entry.period_number == 4
            for entry in result.entries
        ))
        self.assertFalse(any(entry.activity_type == "no_class" for entry in result.entries))

    def test_library_no_class_and_seminar_are_fixed_and_block_subject_slots(self):
        client = _fixture_client()
        client.tables["class_sections"][0]["fixed_classroom_id"] = CLASSROOM_ID
        fixed_types = ["library", "no_class", "seminar"]
        extra_slots = []
        assignments = []
        for period, activity_type in enumerate(fixed_types, start=1):
            time_slot_id = f"{period + 6:08d}-8888-4888-8888-888888888888"
            extra_slots.append({
                "id": time_slot_id, "day_of_week": 2, "period_number": period,
                "start_time": f"{7 + period:02d}:00", "end_time": f"{8 + period:02d}:00", "is_break": False, "is_demo": False,
            })
            assignments.append({
                "id": str(UUID(int=UUID(FIXED_ACTIVITY_ID).int + period)), "section_id": SECTION_ID,
                "time_slot_id": time_slot_id, "day_of_week": 2, "period_number": period,
                "activity_type": activity_type,
            })
            client.tables["faculty_availability"].append({"faculty_id": FACULTY_ID, "day_of_week": 2, "period_number": period, "is_available": True})
        client.tables["time_slots"].extend(extra_slots)
        client.tables["section_activity_assignments"] = assignments

        readiness = validate_timetable_inputs(client, [UUID(SECTION_ID)], UUID(BRANCH_ID))
        self.assertTrue(readiness.ready, [issue.message for issue in readiness.errors])
        result = generate_timetable_preview(client, UUID(YEAR_ID), [UUID(SECTION_ID)])

        self.assertIn(result.status, {"OPTIMAL", "FEASIBLE"})
        fixed_entries = [entry for entry in result.entries if entry.activity_type in fixed_types]
        self.assertEqual({entry.activity_type for entry in fixed_entries}, set(fixed_types))
        self.assertEqual({(entry.day_of_week, entry.period_number) for entry in fixed_entries}, {(2, 1), (2, 2), (2, 3)})
        self.assertTrue(all(entry.faculty_id is None and entry.classroom_id is None for entry in fixed_entries))
        self.assertEqual(result.scheduled_periods, 6)
        self.assertFalse(any(entry.day_of_week == 2 and entry.period_number in {1, 2, 3} and entry.activity_type == "normal" for entry in result.entries))
        fixed_theory_blocks = [block for block in result.diagnostics.session_blocks if block.subject_id == UUID(THEORY_ID)]
        self.assertFalse(any(candidate.day_of_week == 2 and candidate.start_period in {1, 2, 3} for block in fixed_theory_blocks for candidate in block.candidate_placements))

    def test_fixed_section_activity_on_break_is_a_readiness_error(self):
        client = _fixture_client()
        client.tables["section_activity_assignments"] = [{
            "id": FIXED_ACTIVITY_ID, "section_id": SECTION_ID,
            "time_slot_id": "c0000000-0000-4000-8000-000000000004", "day_of_week": 1, "period_number": 4, "activity_type": "library",
        }]
        result = validate_timetable_inputs(client, [UUID(SECTION_ID)])
        self.assertTrue(any(issue.code == "section_activity_invalid_slot" and "break period" in issue.message for issue in result.errors))

    def test_duplicate_fixed_section_activity_is_a_readiness_error(self):
        client = _fixture_client()
        assignment = {"id": FIXED_ACTIVITY_ID, "section_id": SECTION_ID, "time_slot_id": "b0000000-0000-4000-8000-000000000001", "day_of_week": 1, "period_number": 1, "activity_type": "library"}
        client.tables["section_activity_assignments"] = [assignment, {**assignment, "id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "activity_type": "no_class"}]
        result = validate_timetable_inputs(client, [UUID(SECTION_ID)])
        self.assertTrue(any(issue.code == "section_activity_duplicate" for issue in result.errors))

    def _special_activity_client(self, activity_type):
        client = _fixture_client()
        client.tables["subjects"] = [{
            "id": THEORY_ID, "subject_code": "ACT1", "subject_name": activity_type.replace("_", " ").title(),
            "branch_id": BRANCH_ID, "year_of_study": 3, "semester_number": 1,
            "subject_type": "theory", "activity_type": activity_type,
            "periods_per_week": 2, "consecutive_periods": 1, "is_active": True, "classroom_id": None,
        }]
        client.tables["faculty_subjects"] = []
        client.tables["faculty_availability"] = []
        return client

    def test_normal_subject_still_requires_faculty(self):
        client = _fixture_client()
        client.tables["faculty_subjects"] = [row for row in client.tables["faculty_subjects"] if row["subject_id"] != THEORY_ID]
        client.tables["class_sections"][0]["fixed_classroom_id"] = CLASSROOM_ID
        result = validate_timetable_inputs(client, [UUID(SECTION_ID)])
        self.assertFalse(result.ready)
        self.assertTrue(any(issue.code == "subject_without_active_faculty" and issue.subject_id == UUID(THEORY_ID) for issue in result.errors))

    def test_library_schedules_without_faculty_or_default_room(self):
        self._assert_special_activity_schedules("library")

    def test_no_class_schedules_without_faculty_or_default_room(self):
        self._assert_special_activity_schedules("no_class")

    def test_subject_activity_metadata_does_not_create_section_activities(self):
        client = self._special_activity_client("library")
        client.tables["subjects"].append({
            "id": LAB_ID, "subject_code": "NC1", "subject_name": "No Class", "branch_id": BRANCH_ID,
            "year_of_study": 3, "semester_number": 1, "subject_type": "theory", "activity_type": "no_class",
            "periods_per_week": 2, "consecutive_periods": 1, "is_active": True, "classroom_id": None,
        })
        client.tables["time_slots"] = [
            {"day_of_week": 1, "period_number": period, "start_time": f"{8 + period:02d}:00", "end_time": f"{9 + period:02d}:00", "is_break": False, "is_demo": False}
            for period in range(1, 5)
        ]
        result = generate_timetable_preview(client, UUID(YEAR_ID), [UUID(SECTION_ID)])
        self.assertIn(result.status, {"OPTIMAL", "FEASIBLE"})
        self.assertEqual(result.scheduled_periods, 0)
        self.assertEqual(result.entries, [])

    def _assert_special_activity_schedules(self, activity_type):
        client = self._special_activity_client(activity_type)
        client.tables["section_activity_assignments"] = [{
            "id": FIXED_ACTIVITY_ID, "section_id": SECTION_ID,
            "time_slot_id": "b0000000-0000-4000-8000-000000000001",
            "day_of_week": 1, "period_number": 1, "activity_type": activity_type,
        }]
        result = generate_timetable_preview(client, UUID(YEAR_ID), [UUID(SECTION_ID)])
        self.assertIn(result.status, {"OPTIMAL", "FEASIBLE"})
        self.assertEqual(result.scheduled_periods, 1)
        self.assertTrue(all(entry.activity_type == activity_type for entry in result.entries))
        self.assertEqual([(entry.day_of_week, entry.period_number) for entry in result.entries], [(1, 1)])
        self.assertTrue(all(entry.faculty_id is None and entry.faculty_name is None for entry in result.entries))
        self.assertTrue(all(entry.classroom_id is None and entry.room_code is None for entry in result.entries))
        occupied = [(entry.day_of_week, entry.period_number + offset) for entry in result.entries for offset in range(entry.period_count)]
        self.assertEqual(len(occupied), len(set(occupied)))

    def test_generates_required_periods_and_consecutive_lab(self):
        client = _fixture_client()
        client.tables["class_sections"][0]["fixed_classroom_id"] = CLASSROOM_ID
        result = generate_timetable_preview(client, UUID(YEAR_ID), [UUID(SECTION_ID)])

        self.assertIn(result.status, {"OPTIMAL", "FEASIBLE"})
        self.assertEqual(result.diagnostics.section_periods[0].required_periods, 3)
        self.assertEqual(result.diagnostics.section_periods[0].available_periods, 3)
        self.assertEqual([block.required_period_count for block in result.diagnostics.session_blocks if block.subject_id == UUID(LAB_ID)], [2])
        self.assertEqual([block.candidate_placement_count for block in result.diagnostics.session_blocks if block.subject_id == UUID(LAB_ID)], [2])
        self.assertEqual(result.scheduled_periods, 3)
        self.assertEqual({slot.period_number for slot in result.teaching_slots}, {1, 2, 3})
        theory = next(entry for entry in result.entries if entry.subject_id == UUID(THEORY_ID))
        lab = next(entry for entry in result.entries if entry.subject_id == UUID(LAB_ID))
        self.assertEqual(theory.period_count, 1)
        self.assertEqual(lab.period_count, 2)
        self.assertEqual(theory.day_of_week, lab.day_of_week)
        self.assertIn(theory.period_number, {lab.period_number - 1, lab.period_number + 2})
        self.assertEqual(lab.classroom_id, UUID(LAB_ROOM_ID))
        self.assertEqual(theory.classroom_id, UUID(CLASSROOM_ID))

    def test_generation_ranks_up_to_eight_distinct_independently_validated_candidates(self):
        from app.services.timetable_quality import rank_timetable_candidates as rank_impl

        client = _fixture_client()
        client.tables["class_sections"][0]["fixed_classroom_id"] = CLASSROOM_ID
        client.tables["faculty"][0]["max_weekly_periods"] = 5
        client.tables["subjects"][1]["periods_per_week"] = 4
        client.tables["subjects"][1]["consecutive_periods"] = 2
        client.tables["faculty_availability"] = [
            {"faculty_id": FACULTY_ID, "day_of_week": 1, "period_number": period, "is_available": True}
            for period in range(1, 8)
        ] + [
            {"faculty_id": ASSISTANT_FACULTY_ID, "day_of_week": 1, "period_number": period, "is_available": True}
            for period in range(1, 8)
        ]
        client.tables["time_slots"] = [
            {"id": f"a1000000-0000-4000-8000-00000000000{period}", "day_of_week": 1,
             "slot_order": period, "period_number": period, "start_time": f"{8 + period:02d}:00",
             "end_time": f"{9 + period:02d}:00", "is_break": False, "is_enabled": True, "is_demo": False}
            for period in range(1, 8)
        ]
        independently_checked = []
        candidates_received_by_ranker = []

        def validate_spy(entries, *args):
            errors = _validate_generated_entries(entries, *args)
            independently_checked.append((entries, errors))
            return errors

        def rank_spy(candidates, *args, **kwargs):
            candidates_received_by_ranker.extend(candidates)
            return rank_impl(candidates, *args, **kwargs)

        with patch("app.services.timetable_generation._validate_generated_entries", side_effect=validate_spy), \
                patch("app.services.timetable_quality.rank_timetable_candidates", side_effect=rank_spy):
            result = generate_timetable_preview(client, UUID(YEAR_ID), [UUID(SECTION_ID)])

        signatures = [tuple(sorted((str(entry.subject_id), entry.day_of_week, entry.period_number, entry.period_count) for entry in candidate)) for candidate in candidates_received_by_ranker]
        self.assertEqual(len(candidates_received_by_ranker), 8)
        self.assertEqual(len(set(signatures)), 8)
        self.assertEqual(len(independently_checked), 8)
        self.assertTrue(all(not errors for _, errors in independently_checked))
        self.assertEqual(result.quality.validated_candidate_count, 8)
        self.assertEqual(result.quality.training_status, "fallback")
        self.assertEqual(result.quality.training_note, "authenticated_feedback_database_client_unavailable")
        self.assertIsNotNone(result.generation_group_id)
        self.assertEqual(len(result.candidate_signature), 64)
        stored_candidate = client.tables["timetable_generation_candidates"][0]
        self.assertEqual(stored_candidate["feature_snapshot"], result.quality.feature_values)
        self.assertEqual(len(stored_candidate["candidate_snapshot"]["entries"]), len(result.entries))
        self.assertLessEqual(result.solver_seconds, 20.0)
        self.assertGreaterEqual(result.quality.score, 0)
        self.assertLessEqual(result.quality.score, 100)

    def test_generation_preserves_optimal_solver_status(self):
        client = _fixture_client()
        client.tables["class_sections"][0]["fixed_classroom_id"] = CLASSROOM_ID

        result = generate_timetable_preview(client, UUID(YEAR_ID), [UUID(SECTION_ID)])

        self.assertEqual(result.status, "OPTIMAL")

    def test_generation_elapsed_time_includes_validation_and_ranking(self):
        from app.services.timetable_quality import rank_timetable_candidates as rank_impl

        client = _fixture_client()
        client.tables["class_sections"][0]["fixed_classroom_id"] = CLASSROOM_ID
        observed_deadlines = []
        observed_remaining = []

        def slow_validation(*args):
            sleep(0.02)
            return validate_timetable_inputs(*args)

        def slow_rank(candidates, sections, slots, deadline=None):
            observed_deadlines.append(deadline)
            observed_remaining.append(deadline - monotonic())
            sleep(0.03)
            return rank_impl(candidates, sections, slots, deadline=deadline)

        with patch("app.services.timetable_generation.validate_timetable_inputs", side_effect=slow_validation) as validation_spy, \
                patch("app.services.timetable_quality.rank_timetable_candidates", side_effect=slow_rank):
            result = generate_timetable_preview(client, UUID(YEAR_ID), [UUID(SECTION_ID)])

        validation_spy.assert_called_once()
        self.assertEqual(len(observed_deadlines), 1)
        self.assertIsNotNone(observed_deadlines[0])
        self.assertLess(observed_remaining[0], 20.0)
        self.assertGreaterEqual(result.generation_seconds, 0.05)

    def test_no_good_cut_excludes_only_the_exact_selected_combination(self):
        from ortools.sat.python import cp_model

        feasible_combinations = ((True, False), (False, True), (False, False))
        for left_value, right_value in feasible_combinations:
            model = cp_model.CpModel()
            left_first = model.NewBoolVar("left_first")
            left_second = model.NewBoolVar("left_second")
            right_first = model.NewBoolVar("right_first")
            right_second = model.NewBoolVar("right_second")
            model.Add(left_first + left_second == 1)
            model.Add(right_first + right_second == 1)
            _add_no_good_cut(model, [left_first, right_first])
            model.Add(left_first == int(left_value))
            model.Add(right_first == int(right_value))

            solver = cp_model.CpSolver()
            self.assertIn(solver.Solve(model), (cp_model.OPTIMAL, cp_model.FEASIBLE))

        model = cp_model.CpModel()
        left_first = model.NewBoolVar("left_first")
        left_second = model.NewBoolVar("left_second")
        right_first = model.NewBoolVar("right_first")
        right_second = model.NewBoolVar("right_second")
        model.Add(left_first + left_second == 1)
        model.Add(right_first + right_second == 1)
        _add_no_good_cut(model, [left_first, right_first])
        model.Add(left_first == 1)
        model.Add(right_first == 1)
        self.assertEqual(cp_model.CpSolver().Solve(model), cp_model.INFEASIBLE)

    def test_candidates_differing_only_by_faculty_or_room_have_distinct_signatures(self):
        client = _fixture_client()
        client.tables["class_sections"][0]["fixed_classroom_id"] = CLASSROOM_ID
        result = generate_timetable_preview(client, UUID(YEAR_ID), [UUID(SECTION_ID)])
        entry = next(row for row in result.entries if row.subject_id is not None)

        faculty_variant = [entry.model_copy(update={"faculty_id": UUID(SECOND_FACULTY_ID)})]
        room_variant = [entry.model_copy(update={"classroom_id": UUID(ALT_ROOM_ID)})]

        self.assertNotEqual(_candidate_signature([entry]), _candidate_signature(faculty_variant))
        self.assertNotEqual(_candidate_signature([entry]), _candidate_signature(room_variant))

    def test_subject_override_replaces_section_default(self):
        client = _fixture_client()
        client.tables["class_sections"][0]["fixed_classroom_id"] = CLASSROOM_ID
        override_id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        client.tables["classrooms"].append({"id": override_id, "room_code": "R2", "room_name": "Override Room", "room_type": "classroom", "capacity": 40, "is_active": True})
        client.tables["subjects"][0]["classroom_id"] = override_id

        result = generate_timetable_preview(client, UUID(YEAR_ID), [UUID(SECTION_ID)])

        self.assertIn(result.status, {"OPTIMAL", "FEASIBLE"})
        theory = next(entry for entry in result.entries if entry.subject_id == UUID(THEORY_ID))
        self.assertEqual(theory.classroom_id, UUID(override_id))

    def test_shared_fixed_room_is_reused_without_simultaneous_sections(self):
        client, second_section_id = _two_section_client()

        result = generate_timetable_preview(client, UUID(YEAR_ID), [UUID(SECTION_ID), UUID(second_section_id)])

        self.assertIn(result.status, {"OPTIMAL", "FEASIBLE"})
        theory_entries = [entry for entry in result.entries if entry.subject_id == UUID(THEORY_ID)]
        self.assertEqual(len(theory_entries), 2)
        self.assertTrue(all(entry.classroom_id == UUID(CLASSROOM_ID) for entry in theory_entries))
        self.assertNotEqual((theory_entries[0].day_of_week, theory_entries[0].period_number), (theory_entries[1].day_of_week, theory_entries[1].period_number))
        occupied = set()
        for entry in result.entries:
            for period in range(entry.period_number, entry.period_number + entry.period_count):
                key = (entry.classroom_id, entry.day_of_week, period)
                self.assertNotIn(key, occupied)
                occupied.add(key)

    def test_cross_branch_generation_is_rejected_before_room_constraints(self):
        client, second_section_id = _two_section_client()
        second_branch_id = "88888888-8888-4888-8888-888888888888"
        second_subject_id = "99999999-9999-4999-8999-999999999999"
        second_faculty_id = client.tables["faculty"][1]["id"]
        client.tables["branches"].append({"id": second_branch_id, "code": "EE", "name": "Electrical"})
        client.tables["class_sections"][1]["branch_id"] = second_branch_id
        client.tables["subjects"] = [client.tables["subjects"][0], {
            "id": second_subject_id, "subject_code": "T201", "subject_name": "Second theory", "branch_id": second_branch_id,
            "year_of_study": 3, "semester_number": 1, "subject_type": "theory", "periods_per_week": 1,
            "consecutive_periods": 1, "is_active": True,
        }]
        client.tables["faculty_subjects"] = [{"faculty_id": FACULTY_ID, "subject_id": THEORY_ID}, {"faculty_id": second_faculty_id, "subject_id": second_subject_id}]

        with self.assertRaises(HTTPException) as caught:
            generate_timetable_preview(client, UUID(YEAR_ID), [UUID(SECTION_ID), UUID(second_section_id)], UUID(BRANCH_ID))
        self.assertEqual(caught.exception.status_code, 422)
        self.assertIn("requested branch", caught.exception.detail)

    def test_cross_branch_room_conflict_request_is_rejected(self):
        client, second_section_id = _two_section_client()
        second_branch_id = "88888888-8888-4888-8888-888888888888"
        second_subject_id = "99999999-9999-4999-8999-999999999999"
        second_faculty_id = client.tables["faculty"][1]["id"]
        client.tables["branches"].append({"id": second_branch_id, "code": "EE", "name": "Electrical"})
        client.tables["class_sections"][1]["branch_id"] = second_branch_id
        client.tables["subjects"] = [client.tables["subjects"][0], {
            "id": second_subject_id, "subject_code": "T201", "subject_name": "Second theory", "branch_id": second_branch_id,
            "year_of_study": 3, "semester_number": 1, "subject_type": "theory", "periods_per_week": 1,
            "consecutive_periods": 1, "is_active": True,
        }]
        client.tables["faculty_subjects"] = [{"faculty_id": FACULTY_ID, "subject_id": THEORY_ID}, {"faculty_id": second_faculty_id, "subject_id": second_subject_id}]
        client.tables["faculty"] = [
            {"id": FACULTY_ID, "full_name": "Demo Faculty", "max_weekly_periods": 1, "is_active": True},
            {"id": second_faculty_id, "full_name": "Second Faculty", "max_weekly_periods": 1, "is_active": True},
        ]
        client.tables["faculty_availability"] = [
            {"faculty_id": FACULTY_ID, "day_of_week": 1, "period_number": 1, "is_available": True},
            {"faculty_id": second_faculty_id, "day_of_week": 1, "period_number": 1, "is_available": True},
        ]
        client.tables["time_slots"] = [{"day_of_week": 1, "period_number": 1, "start_time": "09:00", "end_time": "10:00", "is_break": False, "is_demo": False}]

        with self.assertRaises(HTTPException) as caught:
            generate_timetable_preview(client, UUID(YEAR_ID), [UUID(SECTION_ID), UUID(second_section_id)], UUID(BRANCH_ID))
        self.assertEqual(caught.exception.status_code, 422)

    def test_three_period_lab_is_one_three_period_session_block(self):
        client = _fixture_client()
        client.tables["class_sections"][0]["fixed_classroom_id"] = CLASSROOM_ID
        client.tables["subjects"][1]["periods_per_week"] = 3
        client.tables["subjects"][1]["consecutive_periods"] = 3
        client.tables["faculty"][0]["max_weekly_periods"] = 4
        client.tables["faculty_availability"].append({"faculty_id": FACULTY_ID, "day_of_week": 1, "period_number": 4, "is_available": True})
        client.tables["time_slots"] = [
            {"day_of_week": 1, "period_number": period, "start_time": f"{8 + period:02d}:00", "end_time": f"{9 + period:02d}:00", "is_break": False, "is_demo": False}
            for period in range(1, 5)
        ] + [{"day_of_week": 1, "period_number": 5, "start_time": "13:00", "end_time": "14:00", "is_break": True, "is_demo": False}]

        result = generate_timetable_preview(client, UUID(YEAR_ID), [UUID(SECTION_ID)])

        self.assertIn(result.status, {"OPTIMAL", "FEASIBLE"})
        lab_blocks = [block for block in result.diagnostics.session_blocks if block.subject_id == UUID(LAB_ID)]
        self.assertEqual(len(lab_blocks), 1)
        self.assertEqual(lab_blocks[0].required_period_count, 3)
        self.assertEqual(lab_blocks[0].candidate_placement_count, 2)

    def test_lab_assistant_availability_workload_and_schedule_conflicts_are_enforced(self):
        from app.services.timetable_validation import validate_timetable_inputs

        unavailable = _fixture_client()
        unavailable.tables["faculty_availability"] = [
            row for row in unavailable.tables["faculty_availability"]
            if row["faculty_id"] != ASSISTANT_FACULTY_ID
        ]
        availability_result = validate_timetable_inputs(unavailable, [UUID(SECTION_ID)], UUID(BRANCH_ID))
        assistant_availability_issues = [
            issue for issue in availability_result.errors
            if issue.code in {"laboratory_faculty_availability_insufficient", "faculty_weekly_availability_insufficient"}
            and (issue.faculty_id == UUID(ASSISTANT_FACULTY_ID) or "Assistant Faculty" in issue.message)
        ]
        self.assertTrue(assistant_availability_issues)

        over_limit = _fixture_client()
        over_limit.tables["faculty"][1]["max_weekly_periods"] = 1
        workload_result = validate_timetable_inputs(over_limit, [UUID(SECTION_ID)], UUID(BRANCH_ID))
        self.assertTrue(any(
            issue.code == "faculty_weekly_limit_exceeded" and issue.faculty_id == UUID(ASSISTANT_FACULTY_ID)
            for issue in workload_result.errors
        ))

        conflict_case = _fixture_client()
        conflict_case.tables["class_sections"][0]["fixed_classroom_id"] = CLASSROOM_ID
        conflict_case.tables["faculty_subjects"] = [
            {"faculty_id": ASSISTANT_FACULTY_ID, "subject_id": THEORY_ID},
        ]
        generated = generate_timetable_preview(conflict_case, UUID(YEAR_ID), [UUID(SECTION_ID)], UUID(BRANCH_ID))
        self.assertIn(generated.status, {"OPTIMAL", "FEASIBLE"})
        lab_entry = next(entry for entry in generated.entries if entry.subject_id == UUID(LAB_ID))
        theory_entry = next(entry for entry in generated.entries if entry.subject_id == UUID(THEORY_ID))
        self.assertEqual([item.faculty_id for item in lab_entry.assistant_faculty], [UUID(ASSISTANT_FACULTY_ID)])
        self.assertEqual(theory_entry.faculty_id, UUID(ASSISTANT_FACULTY_ID))
        lab_periods = set(range(lab_entry.period_number, lab_entry.period_number + lab_entry.period_count))
        theory_periods = set(range(theory_entry.period_number, theory_entry.period_number + theory_entry.period_count))
        self.assertTrue(
            lab_entry.day_of_week != theory_entry.day_of_week or not (lab_periods & theory_periods),
            "Assistant faculty cannot be assigned to overlapping lab and theory periods.",
        )

    def test_break_independent_teaching_periods_keep_saturday_sequence_consecutive(self):
        client = _fixture_client()
        client.tables["class_sections"][0]["fixed_classroom_id"] = CLASSROOM_ID
        client.tables["subjects"] = [{
            **client.tables["subjects"][1], "periods_per_week": 3, "consecutive_periods": 3,
        }]
        client.tables["faculty_subjects"] = [{"faculty_id": FACULTY_ID, "subject_id": LAB_ID}]
        client.tables["faculty"][0]["max_weekly_periods"] = 4
        client.tables["faculty_availability"] = [
            {"faculty_id": FACULTY_ID, "day_of_week": 6, "period_number": period, "is_available": True}
            for period in (1, 2, 3, 4)
        ] + [
            {"faculty_id": ASSISTANT_FACULTY_ID, "day_of_week": 6, "period_number": period, "is_available": True}
            for period in (1, 2, 3, 4)
        ]
        client.tables["time_slots"] = [
            {"id": f"f0000000-0000-4000-8000-00000000000{order}", "day_of_week": 6,
             "slot_order": order, "period_number": period, "start_time": start, "end_time": end,
             "is_break": is_break, "is_demo": False}
            for order, period, start, end, is_break in [
                (1, 1, "09:00", "10:00", False),
                (2, 2, "10:30", "11:30", False),
                (3, None, "11:30", "11:45", True),
                (4, 3, "11:45", "12:45", False),
                (5, None, "12:45", "13:45", True),
                (6, 4, "13:45", "14:45", False),
            ]
        ]

        result = generate_timetable_preview(client, UUID(YEAR_ID), [UUID(SECTION_ID)])

        block = next(row for row in result.diagnostics.session_blocks if row.subject_id == UUID(LAB_ID))
        self.assertEqual(block.required_period_count, 3)
        self.assertEqual(block.candidate_placement_count, 2)
        self.assertEqual({(candidate.day_of_week, candidate.start_period) for candidate in block.candidate_placements}, {(6, 1), (6, 2)})
        self.assertEqual([(slot.slot_order, slot.period_number) for slot in result.teaching_slots], [(1, 1), (2, 2), (4, 3), (6, 4)])
        self.assertEqual([(slot.slot_order, slot.period_number) for slot in result.break_slots], [(3, None), (5, None)])

        saved = save_timetable_run(client, SaveTimetableRequest(
            save_request_id=UUID("cccccccc-cccc-4ccc-8ccc-cccccccccccc"),
            branch_id=UUID(BRANCH_ID),
            academic_year_id=UUID(YEAR_ID),
            section_ids=[UUID(SECTION_ID)],
            input_fingerprint=result.input_fingerprint,
            entries=result.entries,
        ))
        self.assertEqual(saved.period_model_version, 2)
        self.assertEqual([(slot.slot_order, slot.period_number) for slot in saved.break_slots], [(3, None), (5, None)])
        self.assertEqual([(slot.slot_order, slot.period_number) for slot in saved.teaching_slots], [(1, 1), (2, 2), (4, 3), (6, 4)])

    def test_subject_21_lab_block_crosses_break_when_period_numbers_have_a_gap(self):
        client = _fixture_client()
        subject_21 = "21000000-0000-4000-8000-000000000021"
        client.tables["class_sections"][0]["fixed_classroom_id"] = CLASSROOM_ID
        client.tables["subjects"] = [{
            **client.tables["subjects"][1],
            "id": subject_21,
            "subject_code": "21",
            "subject_name": "Subject 21",
            "periods_per_week": 2,
            "consecutive_periods": 2,
        }]
        client.tables["faculty_subjects"] = [{"faculty_id": FACULTY_ID, "subject_id": subject_21}]
        # The legacy period coordinates have a gap at the break, while slot_order
        # says P2 and P4 are consecutive teaching slots.
        client.tables["faculty_availability"] = [
            {"faculty_id": FACULTY_ID, "day_of_week": 1, "period_number": period, "is_available": True}
            for period in (2, 4)
        ] + [
            {"faculty_id": ASSISTANT_FACULTY_ID, "day_of_week": 1, "period_number": period, "is_available": True}
            for period in (2, 4)
        ]
        client.tables["laboratory_faculty_assignments"][0]["subject_id"] = subject_21
        client.tables["time_slots"] = [
            {"id": "d0000000-0000-4000-8000-000000000001", "day_of_week": 1, "slot_order": 1, "period_number": 1, "start_time": "09:00", "end_time": "10:00", "is_break": False, "is_enabled": True, "is_demo": False},
            {"id": "d0000000-0000-4000-8000-000000000002", "day_of_week": 1, "slot_order": 2, "period_number": 2, "start_time": "10:00", "end_time": "11:00", "is_break": False, "is_enabled": True, "is_demo": False},
            {"id": "d0000000-0000-4000-8000-000000000003", "day_of_week": 1, "slot_order": 3, "period_number": None, "start_time": "11:00", "end_time": "11:15", "is_break": True, "is_enabled": True, "is_demo": False},
            {"id": "d0000000-0000-4000-8000-000000000004", "day_of_week": 1, "slot_order": 4, "period_number": 4, "start_time": "11:15", "end_time": "12:15", "is_break": False, "is_enabled": True, "is_demo": False},
            {"id": "d0000000-0000-4000-8000-000000000005", "day_of_week": 1, "slot_order": 5, "period_number": 5, "start_time": "12:15", "end_time": "13:15", "is_break": False, "is_enabled": True, "is_demo": False},
        ]

        result = generate_timetable_preview(client, UUID(YEAR_ID), [UUID(SECTION_ID)])

        self.assertIsNotNone(result.diagnostics, result.errors)
        block = next(row for row in result.diagnostics.session_blocks if row.subject_id == UUID(subject_21))
        self.assertEqual(block.candidate_placement_count, 1)
        subject_diagnostic = next(row for row in result.diagnostics.subjects if row.subject_id == UUID(subject_21))
        self.assertEqual(subject_diagnostic.candidate_starts_per_block, [["Day 1, periods 2, 4"]])
        self.assertEqual(block.candidate_placements[0].slot_periods, [2, 4])
        self.assertEqual([(entry.period_number, entry.period_count, entry.start_time, entry.end_time) for entry in result.entries], [(2, 2, "10:00", "12:15")])
        self.assertIn(result.status, {"OPTIMAL", "FEASIBLE"})

        saved_run_id = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"
        with patch("app.services.timetable_generation.saved_cross_branch_occupancies", return_value=[{
            "branch_id": "ME", "run_id": saved_run_id, "day_of_week": 1,
            "start_time": "11:00", "end_time": "11:30",
            "faculty_id": FACULTY_ID, "classroom_id": None,
        }]):
            blocked = generate_timetable_preview(client, UUID(YEAR_ID), [UUID(SECTION_ID)])

        blocked_session = next(row for row in blocked.diagnostics.session_blocks if row.subject_id == UUID(subject_21))
        self.assertEqual(blocked.status, "INFEASIBLE")
        self.assertEqual(blocked_session.candidate_placement_count, 1)
        self.assertEqual(blocked_session.candidate_count_after_saved_conflicts, 0)
        self.assertTrue(any(saved_run_id in reason and "faculty" in reason for reason in blocked_session.saved_cross_branch_conflicts))

    def test_pairwise_candidate_conflicts_use_actual_teaching_period_coordinates(self):
        first = SessionBlockDiagnostic(
            section_id=UUID(SECTION_ID), section_name="GENERAL", subject_id=UUID(THEORY_ID),
            subject_code="20", block_index=1, required_period_count=2,
            candidate_placement_count=1, candidate_starts=["Day 1, periods 2, 4"],
            candidate_faculty_ids=[UUID(FACULTY_ID)], candidate_placements=[CandidatePlacementDiagnostic(
                day_of_week=1, start_period=2, period_count=2, slot_periods=[2, 4],
                faculty_id=UUID(FACULTY_ID), classroom_id=UUID(CLASSROOM_ID),
            )],
        )
        second = SessionBlockDiagnostic(
            section_id=UUID(SECTION_ID), section_name="GENERAL", subject_id=UUID(LAB_ID),
            subject_code="21", block_index=1, required_period_count=1,
            candidate_placement_count=1, candidate_starts=["Day 1, period 3"],
            candidate_faculty_ids=[UUID(FACULTY_ID)], candidate_placements=[CandidatePlacementDiagnostic(
                day_of_week=1, start_period=3, period_count=1, slot_periods=[3],
                faculty_id=UUID(FACULTY_ID), classroom_id=UUID(CLASSROOM_ID),
            )],
        )

        pair = _session_pair_analysis([first, second])[0]

        self.assertEqual(pair.conflict_pair_count, 0)
        self.assertEqual(pair.compatible_pair_count, 1)

    def test_candidate_diagnostics_include_duplicate_assignment_rows(self):
        client = _fixture_client()
        client.tables["class_sections"][0]["fixed_classroom_id"] = CLASSROOM_ID
        client.tables["faculty_subjects"].append({"faculty_id": FACULTY_ID, "subject_id": THEORY_ID})

        result = generate_timetable_preview(client, UUID(YEAR_ID), [UUID(SECTION_ID)])

        theory_diagnostic = next(row for row in result.diagnostics.subjects if row.subject_id == UUID(THEORY_ID))
        theory_block = next(row for row in result.diagnostics.session_blocks if row.subject_id == UUID(THEORY_ID))
        self.assertEqual(theory_diagnostic.duplicate_faculty_mapping_count, 1)
        self.assertEqual(theory_block.candidate_placement_count, 6)

    def test_session_candidates_include_each_valid_day_and_period(self):
        client = _fixture_client()
        client.tables["class_sections"][0]["fixed_classroom_id"] = CLASSROOM_ID
        client.tables["subjects"] = [client.tables["subjects"][0]]
        client.tables["faculty_subjects"] = [{"faculty_id": FACULTY_ID, "subject_id": THEORY_ID}]
        client.tables["time_slots"] = [
            {"day_of_week": day, "period_number": period, "start_time": "09:00", "end_time": "10:00", "is_break": False, "is_demo": False}
            for day in (1, 2) for period in (1, 2)
        ]
        client.tables["faculty_availability"] = [
            {"faculty_id": FACULTY_ID, "day_of_week": day, "period_number": period, "is_available": True}
            for day in (1, 2) for period in (1, 2)
        ]

        result = generate_timetable_preview(client, UUID(YEAR_ID), [UUID(SECTION_ID)])

        block = next(row for row in result.diagnostics.session_blocks if row.subject_id == UUID(THEORY_ID))
        self.assertEqual(block.candidate_placement_count, 4)
        self.assertEqual({choice.day_of_week for choice in block.candidate_placements}, {1, 2})
        self.assertEqual({choice.start_period for choice in block.candidate_placements}, {1, 2})

    def test_cross_branch_faculty_request_is_rejected_even_with_distinct_faculty_ids(self):
        client, second_section_id = _two_section_client()
        second_branch_id = "88888888-8888-4888-8888-888888888888"
        second_subject_id = "99999999-9999-4999-8999-999999999999"
        second_faculty_id = client.tables["faculty"][1]["id"]
        other_room_id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        client.tables["branches"].append({"id": second_branch_id, "code": "EE", "name": "Electrical"})
        client.tables["class_sections"][1]["branch_id"] = second_branch_id
        client.tables["class_sections"][1]["fixed_classroom_id"] = other_room_id
        client.tables["classrooms"].append({"id": other_room_id, "room_code": "R2", "room_name": "Room 2", "room_type": "classroom", "capacity": 40, "is_active": True})
        client.tables["subjects"] = [client.tables["subjects"][0], {
            "id": second_subject_id, "subject_code": "T201", "subject_name": "Second theory", "branch_id": second_branch_id,
            "year_of_study": 3, "semester_number": 1, "subject_type": "theory", "periods_per_week": 1,
            "consecutive_periods": 1, "is_active": True,
        }]
        client.tables["faculty_subjects"] = [{"faculty_id": FACULTY_ID, "subject_id": THEORY_ID}, {"faculty_id": second_faculty_id, "subject_id": second_subject_id}]
        client.tables["faculty"] = [
            {"id": FACULTY_ID, "full_name": "Same Name", "max_weekly_periods": 1, "is_active": True},
            {"id": second_faculty_id, "full_name": "Same Name", "max_weekly_periods": 1, "is_active": True},
        ]
        client.tables["faculty_availability"] = [
            {"faculty_id": FACULTY_ID, "day_of_week": 1, "period_number": 1, "is_available": True},
            {"faculty_id": second_faculty_id, "day_of_week": 1, "period_number": 1, "is_available": True},
        ]
        client.tables["time_slots"] = [{"day_of_week": 1, "period_number": 1, "start_time": "09:00", "end_time": "10:00", "is_break": False, "is_demo": False}]

        with self.assertRaises(HTTPException) as caught:
            generate_timetable_preview(client, UUID(YEAR_ID), [UUID(SECTION_ID), UUID(second_section_id)], UUID(BRANCH_ID))
        self.assertEqual(caught.exception.status_code, 422)

    def test_one_faculty_cannot_teach_two_sections_at_the_same_time(self):
        client, second_section_id = _two_section_client()
        other_room_id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        client.tables["classrooms"].append({"id": other_room_id, "room_code": "R2", "room_name": "Room 2", "room_type": "classroom", "capacity": 40, "is_active": True})
        client.tables["class_sections"][1]["fixed_classroom_id"] = other_room_id
        client.tables["subjects"] = [client.tables["subjects"][0]]
        client.tables["faculty_subjects"] = [{"faculty_id": FACULTY_ID, "subject_id": THEORY_ID}]
        client.tables["faculty"] = [{"id": FACULTY_ID, "full_name": "Demo Faculty", "max_weekly_periods": 2, "is_active": True}]
        client.tables["faculty_availability"] = [{"faculty_id": FACULTY_ID, "day_of_week": 1, "period_number": period, "is_available": True} for period in (1, 2)]
        client.tables["time_slots"] = [{"day_of_week": 1, "period_number": period, "start_time": f"{8 + period:02d}:00", "end_time": f"{9 + period:02d}:00", "is_break": False, "is_demo": False} for period in (1, 2)]

        result = generate_timetable_preview(client, UUID(YEAR_ID), [UUID(SECTION_ID), UUID(second_section_id)])

        self.assertIn(result.status, {"OPTIMAL", "FEASIBLE"})
        self.assertEqual(len(result.entries), 2)
        self.assertEqual({entry.faculty_id for entry in result.entries}, {UUID(FACULTY_ID)})
        self.assertNotEqual(result.entries[0].period_number, result.entries[1].period_number)

    def test_missing_fixed_classroom_blocks_readiness(self):
        client = _fixture_client()

        result = validate_timetable_inputs(client, [UUID(SECTION_ID)])

        self.assertFalse(result.ready)
        self.assertIn("fixed_classroom_missing", {issue.code for issue in result.errors})

    def test_fixed_classroom_capacity_blocks_readiness(self):
        client = _fixture_client()
        client.tables["class_sections"][0]["fixed_classroom_id"] = CLASSROOM_ID
        client.tables["classrooms"][0]["capacity"] = 20

        result = validate_timetable_inputs(client, [UUID(SECTION_ID)])

        self.assertFalse(result.ready)
        self.assertIn("fixed_classroom_capacity_insufficient", {issue.code for issue in result.errors})

    def test_subject_override_capacity_error_identifies_section_subject_and_room(self):
        client = _fixture_client()
        client.tables["class_sections"][0]["fixed_classroom_id"] = CLASSROOM_ID
        override_id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        client.tables["classrooms"].append({"id": override_id, "room_code": "SMALL", "room_name": "Small Room", "room_type": "classroom", "capacity": 12, "is_active": True})
        client.tables["subjects"][0]["classroom_id"] = override_id

        result = validate_timetable_inputs(client, [UUID(SECTION_ID)])

        issue = next(issue for issue in result.errors if issue.code == "resolved_classroom_capacity_insufficient")
        self.assertEqual(issue.section_id, UUID(SECTION_ID))
        self.assertEqual(issue.subject_id, UUID(THEORY_ID))
        self.assertEqual(issue.classroom_id, UUID(override_id))
        self.assertIn("SMALL", issue.message)

    def test_lab_subject_override_uses_assigned_lab(self):
        client = _fixture_client()
        client.tables["class_sections"][0]["fixed_classroom_id"] = CLASSROOM_ID

        result = generate_timetable_preview(client, UUID(YEAR_ID), [UUID(SECTION_ID)])

        self.assertIn(result.status, {"OPTIMAL", "FEASIBLE"})
        lab = next(entry for entry in result.entries if entry.subject_id == UUID(LAB_ID))
        self.assertEqual(lab.classroom_id, UUID(LAB_ROOM_ID))

    def test_inactive_fixed_classroom_blocks_readiness(self):
        client = _fixture_client()
        client.tables["class_sections"][0]["fixed_classroom_id"] = CLASSROOM_ID
        client.tables["classrooms"][0]["is_active"] = False

        result = validate_timetable_inputs(client, [UUID(SECTION_ID)])

        self.assertFalse(result.ready)
        self.assertIn("fixed_classroom_inactive", {issue.code for issue in result.errors})

    def test_laboratory_cannot_be_assigned_as_theory_classroom(self):
        client = _fixture_client()
        client.tables["class_sections"][0]["fixed_classroom_id"] = LAB_ROOM_ID

        result = validate_timetable_inputs(client, [UUID(SECTION_ID)])

        self.assertFalse(result.ready)
        self.assertIn("fixed_classroom_unsuitable", {issue.code for issue in result.errors})

    def test_rejects_sections_from_another_academic_year(self):
        client = _fixture_client()
        client.tables["class_sections"][0]["fixed_classroom_id"] = CLASSROOM_ID
        with self.assertRaisesRegex(Exception, "selected academic year"):
            generate_timetable_preview(client, UUID("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"), [UUID(SECTION_ID)])

    def test_preview_uses_only_regular_time_slots(self):
        client = _fixture_client(section_name="A")
        client.tables["class_sections"][0]["fixed_classroom_id"] = CLASSROOM_ID
        client.tables["time_slots"].append({"day_of_week": 1, "period_number": 4, "start_time": "12:00", "end_time": "13:00", "is_break": False, "is_demo": True})

        result = generate_timetable_preview(client, UUID(YEAR_ID), [UUID(SECTION_ID)])

        self.assertIn(result.status, {"OPTIMAL", "FEASIBLE"})
        self.assertEqual({slot.period_number for slot in result.teaching_slots}, {1, 2, 3})

    def test_requested_branch_rejects_section_from_another_branch(self):
        client = _fixture_client()
        other_branch = "88888888-8888-4888-8888-888888888888"
        client.tables["branches"].append({"id": other_branch, "code": "ME", "name": "Mechanical"})
        client.tables["class_sections"].append({"id": "66666666-6666-4666-8666-666666666666", "academic_year_id": YEAR_ID, "branch_id": other_branch, "year_of_study": 3, "semester_number": 1, "section_name": "ME-A", "student_count": 30})
        with self.assertRaises(HTTPException) as caught:
            validate_timetable_inputs(client, [UUID(SECTION_ID), UUID("66666666-6666-4666-8666-666666666666")], UUID(BRANCH_ID))
        self.assertEqual(caught.exception.status_code, 422)
        self.assertIn("requested branch", caught.exception.detail)

    def test_ineligible_faculty_subject_mapping_blocks_readiness(self):
        client = _fixture_client()
        client.tables["faculty_branches"].clear()
        result = validate_timetable_inputs(client, [UUID(SECTION_ID)], UUID(BRANCH_ID))
        self.assertIn("faculty_branch_ineligible", {issue.code for issue in result.errors})

    def test_subject_requirements_only_match_the_selected_branch_and_section_scope(self):
        client = _fixture_client()
        other_branch = "88888888-8888-4888-8888-888888888888"
        client.tables["branches"].append({"id": other_branch, "code": "ME", "name": "Mechanical"})
        client.tables["subjects"].append({**client.tables["subjects"][0], "id": "99999999-9999-4999-8999-999999999999", "branch_id": other_branch, "subject_code": "ME101"})
        result = validate_timetable_inputs(client, [UUID(SECTION_ID)], UUID(BRANCH_ID))
        match = result.section_subject_matches[0]
        self.assertEqual({subject["subject_code"] for subject in match.active_subjects}, {"T101", "L101"})

    def test_saved_run_listing_is_filtered_by_homogeneous_branch(self):
        client, saved = self._saved_edit_case()
        rows = list_saved_timetables(client, UUID(BRANCH_ID))
        self.assertEqual([row.id for row in rows], [saved.id])
        self.assertEqual(list_saved_timetables(client, UUID("88888888-8888-4888-8888-888888888888")), [])

    def test_saved_run_cannot_be_read_or_updated_from_another_branch(self):
        client, saved = self._saved_edit_case()
        other_branch = UUID("88888888-8888-4888-8888-888888888888")
        with self.assertRaises(HTTPException) as read_error:
            get_saved_timetable(client, saved.id, other_branch)
        self.assertEqual(read_error.exception.status_code, 404)
        request = UpdateSavedTimetableRequest(branch_id=other_branch, entries=self._edit_request(list(saved.entries)).entries)
        with self.assertRaises(HTTPException) as edit_error:
            update_saved_timetable_run(client, saved.id, request)
        self.assertEqual(edit_error.exception.status_code, 404)
        self.assertNotEqual(getattr(client, "rpc_name", None), "update_saved_timetable_run")

    def test_legacy_mixed_branch_run_cannot_be_opened_or_edited_in_branch_view(self):
        client = _fixture_client()
        other_section = "66666666-6666-4666-8666-666666666666"
        other_branch = "88888888-8888-4888-8888-888888888888"
        client.tables["timetable_runs"] = [{
            "id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "academic_year_id": YEAR_ID,
            "save_request_id": "legacy", "section_ids_snapshot": [SECTION_ID, other_section],
            "section_snapshots": [
                {"section_id": SECTION_ID, "section_name": "CSE-A", "branch_id": BRANCH_ID, "branch_name": "CSE", "year_of_study": 3, "semester_number": 1},
                {"section_id": other_section, "section_name": "ME-A", "branch_id": other_branch, "branch_name": "Mechanical", "year_of_study": 3, "semester_number": 1},
            ],
        }]
        client.tables["timetable_entries"] = []
        self.assertEqual(list_saved_timetables(client, UUID(BRANCH_ID)), [])
        with self.assertRaises(HTTPException) as caught:
            get_saved_timetable(client, UUID(client.tables["timetable_runs"][0]["id"]), UUID(BRANCH_ID))
        self.assertEqual(caught.exception.status_code, 409)
        self.assertIn("multiple branches", caught.exception.detail)

    def test_fixed_activity_entry_from_unselected_section_is_rejected(self):
        client = _fixture_client()
        client.tables["class_sections"][0]["fixed_classroom_id"] = CLASSROOM_ID
        other_section = "66666666-6666-4666-8666-666666666666"
        client.tables["class_sections"].append({"id": other_section, "academic_year_id": YEAR_ID, "branch_id": BRANCH_ID, "year_of_study": 3, "semester_number": 1, "section_name": "CSE-B", "student_count": 30})
        activity_slot_id = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
        client.tables["time_slots"].append({"id": activity_slot_id, "day_of_week": 2, "period_number": 1, "start_time": "09:00", "end_time": "10:00", "is_break": False, "is_demo": False})
        client.tables["section_activity_assignments"] = [{"id": FIXED_ACTIVITY_ID, "section_id": SECTION_ID, "time_slot_id": activity_slot_id, "day_of_week": 2, "period_number": 1, "activity_type": "library"}]
        preview = generate_timetable_preview(client, UUID(YEAR_ID), [UUID(SECTION_ID)], UUID(BRANCH_ID))
        entries = [entry.model_copy(update={"section_id": UUID(other_section), "section_name": "CSE-B"}) if entry.section_activity_assignment_id else entry for entry in preview.entries]
        request = SaveTimetableRequest(save_request_id=UUID("cccccccc-cccc-4ccc-8ccc-cccccccccccc"), branch_id=UUID(BRANCH_ID), academic_year_id=UUID(YEAR_ID), section_ids=[UUID(SECTION_ID)], input_fingerprint=preview.input_fingerprint, entries=entries)
        with self.assertRaises(HTTPException) as caught:
            save_timetable_run(client, request)
        self.assertEqual(caught.exception.status_code, 422)
        self.assertIn("not in the selected sections", caught.exception.detail)
        self.assertFalse(hasattr(client, "rpc_name"))


if __name__ == "__main__":
    unittest.main()
