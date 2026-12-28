import unittest
from fastapi import HTTPException

from app.services.timetable_persistence import build_faculty_timetable

YEAR = "00000000-0000-4000-8000-000000000001"
FACULTY = "00000000-0000-4000-8000-000000000002"
S1 = "00000000-0000-4000-8000-000000000003"
S2 = "00000000-0000-4000-8000-000000000004"
S3 = "00000000-0000-4000-8000-000000000005"


def run(run_id, created, sections):
    return {"id": run_id, "academic_year_id": YEAR, "save_request_id": f"save-{run_id}", "created_at": created,
            "version_number": 1, "section_ids_snapshot": sections,
            "teaching_slots_snapshot": [{"day_of_week": d, "period_number": 1, "start_time": "09:00", "end_time": "10:00"} for d in (1, 2)]
                + [{"day_of_week": d, "period_number": 3, "start_time": "11:00", "end_time": "12:00"} for d in (1, 2)]
                + [{"day_of_week": d, "period_number": 4, "start_time": "12:00", "end_time": "13:00"} for d in (1, 2)],
            "break_slots_snapshot": [{"day_of_week": 1, "period_number": 2, "start_time": "10:00", "end_time": "10:15"}]}


def entry(row_id, run_id, section_id, section, branch, period, count=1, subject="Math"):
    subject_id = {"e1": "00000000-0000-4000-8000-000000000011", "e2": "00000000-0000-4000-8000-000000000012", "e3": "00000000-0000-4000-8000-000000000013", "old1": "00000000-0000-4000-8000-000000000014", "old2": "00000000-0000-4000-8000-000000000015", "new1": "00000000-0000-4000-8000-000000000016", "wrong": "00000000-0000-4000-8000-000000000017"}[row_id]
    branch_id = {"North": "10000000-0000-4000-8000-000000000001", "South": "20000000-0000-4000-8000-000000000001", "West": "30000000-0000-4000-8000-000000000001"}[branch]
    return {"id": row_id, "timetable_run_id": run_id, "day_of_week": 1, "start_period": period,
            "duration_periods": count, "entry_snapshot": {"section_id": section_id, "section_name": section,
                "branch_id": branch_id, "branch_name": branch, "subject_id": subject_id, "subject_name": subject, "faculty_id": FACULTY,
                "faculty_name": "A. Faculty", "room_code": "R1",
                "start_time": f"{8 + period:02d}:00", "end_time": f"{8 + period + count:02d}:00"}}


class FacultyTimetableTests(unittest.TestCase):
    def build(self, runs, entries, year=YEAR):
        return build_faculty_timetable(year, FACULTY, runs, entries,
            [{"id": FACULTY, "full_name": "A. Faculty", "is_active": True}],
            [{"id": YEAR, "name": "2026-27", "is_active": True}])

    def test_multiple_branches_sections_free_periods_and_conflict(self):
        runs = [run("run-a", "2026-01-01", [S1, S2])]
        entries = [entry("e1", "run-a", S1, "A", "North", 1), entry("e2", "run-a", S2, "B", "South", 1), entry("e3", "run-a", S1, "A", "North", 3, 2, "Lab")]
        result = self.build(runs, entries)
        self.assertEqual({row["branch_name"] for row in result["entries"]}, {"North", "South"})
        self.assertEqual(len(result["conflicts"]), 1)
        self.assertEqual(next(row for row in result["entries"] if row["id"] == "e3")["period_count"], 2)
        self.assertTrue(any(slot["is_break"] for slot in result["periods"]))

    def test_latest_saved_run_per_section_and_year_filter(self):
        old = run("old", "2026-01-01", [S1, S2])
        new = run("new", "2026-02-01", [S1])
        wrong_year = {**run("wrong-year", "2026-03-01", [S3]), "academic_year_id": "year-2"}
        result = self.build([old, new, wrong_year], [entry("old1", "old", S1, "A", "North", 1), entry("old2", "old", S2, "B", "South", 2), entry("new1", "new", S1, "A", "North", 3), entry("wrong", "wrong-year", S3, "C", "West", 1)])
        self.assertEqual({row["id"] for row in result["entries"]}, {"new1", "old2"})
        self.assertEqual(set(result["selected_run_ids"]), {"old", "new"})

    def test_inactive_or_unknown_faculty_is_rejected(self):
        with self.assertRaises(HTTPException):
            build_faculty_timetable(YEAR, FACULTY, [], [], [{"id": FACULTY, "is_active": False}], [{"id": YEAR, "name": "Year"}])

    def test_selected_branch_filters_saved_assignments_and_conflicts(self):
        runs = [run("run-a", "2026-01-01", [S1, S2])]
        entries = [entry("e1", "run-a", S1, "A", "North", 1), entry("e2", "run-a", S2, "B", "South", 1)]
        result = build_faculty_timetable(YEAR, FACULTY, runs, entries,
            [{"id": FACULTY, "full_name": "A. Faculty", "is_active": True}],
            [{"id": YEAR, "name": "2026-27", "is_active": True}], "10000000-0000-4000-8000-000000000001")
        self.assertEqual([row["section_name"] for row in result["entries"]], ["A"])
        self.assertEqual(result["conflicts"], [])


if __name__ == "__main__":
    unittest.main()
