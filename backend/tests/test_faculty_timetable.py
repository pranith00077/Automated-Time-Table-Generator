import unittest
from fastapi import HTTPException

from app.services.timetable_persistence import build_faculty_timetable

YEAR = "00000000-0000-4000-8000-000000000001"
FACULTY = "00000000-0000-4000-8000-000000000002"
FACULTY_B = "00000000-0000-4000-8000-000000000006"
S1 = "00000000-0000-4000-8000-000000000003"
S2 = "00000000-0000-4000-8000-000000000004"
S3 = "00000000-0000-4000-8000-000000000005"


def run(run_id, created, sections, semester=1, year_id=YEAR, year_of_study=2, version=1):
    return {"id": run_id, "academic_year_id": year_id, "save_request_id": f"save-{run_id}", "created_at": created,
            "version_number": version, "section_ids_snapshot": sections,
            "section_snapshots": [{"section_id": section_id, "branch_id": "10000000-0000-4000-8000-000000000001", "semester_number": semester, "year_of_study": year_of_study} for section_id in sections],
            "teaching_slots_snapshot": [{"day_of_week": d, "period_number": 1, "start_time": "09:00", "end_time": "10:00"} for d in (1, 2)]
                + [{"day_of_week": d, "period_number": 3, "start_time": "11:00", "end_time": "12:00"} for d in (1, 2)]
                + [{"day_of_week": d, "period_number": 4, "start_time": "12:00", "end_time": "13:00"} for d in (1, 2)],
            "break_slots_snapshot": [{"day_of_week": 1, "period_number": 2, "start_time": "10:00", "end_time": "10:15"}]}


def entry(row_id, run_id, section_id, section, branch, period, count=1, subject="Math", semester=1, year_of_study=2, primary=FACULTY, assistants=None):
    subject_id = {"e1": "00000000-0000-4000-8000-000000000011", "e2": "00000000-0000-4000-8000-000000000012", "e3": "00000000-0000-4000-8000-000000000013", "old1": "00000000-0000-4000-8000-000000000014", "old2": "00000000-0000-4000-8000-000000000015", "new1": "00000000-0000-4000-8000-000000000016", "wrong": "00000000-0000-4000-8000-000000000017"}.get(row_id, "00000000-0000-4000-8000-000000000018")
    branch_id = {"North": "10000000-0000-4000-8000-000000000001", "South": "20000000-0000-4000-8000-000000000001", "West": "30000000-0000-4000-8000-000000000001"}[branch]
    return {"id": row_id, "timetable_run_id": run_id, "day_of_week": 1, "start_period": period,
            "duration_periods": count, "entry_snapshot": {"section_id": section_id, "section_name": section,
                "branch_id": branch_id, "branch_name": branch, "subject_id": subject_id, "subject_name": subject, "faculty_id": primary,
                "faculty_name": "A. Faculty", "room_code": "R1", "semester_number": semester, "year_of_study": year_of_study,
                "assistant_faculty": assistants or [],
                "start_time": f"{8 + period:02d}:00", "end_time": f"{8 + period + count:02d}:00"}}


class FacultyTimetableTests(unittest.TestCase):
    def build(self, runs, entries, year=YEAR, semester_number=None, year_of_study=None, faculty_id=FACULTY):
        return build_faculty_timetable(year, faculty_id, runs, entries,
            [{"id": FACULTY, "full_name": "A. Faculty", "is_active": True}, {"id": FACULTY_B, "full_name": "B. Faculty", "is_active": True}],
            [{"id": YEAR, "name": "2026-27", "is_active": True}], semester_number=semester_number, year_of_study=year_of_study)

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

    def test_selected_academic_year_and_semester_do_not_mix_periods(self):
        s1_run = run("s1", "2026-02-01", [S1], semester=1)
        s2_run = run("s2", "2026-03-01", [S1], semester=2)
        prior_year = run("prior-year", "2026-04-01", [S2], semester=2, year_id="year-prior")
        entries = [entry("s1-entry", "s1", S1, "A", "North", 1),
                   entry("s2-entry", "s2", S1, "A", "North", 2),
                   entry("old-year-entry", "prior-year", S2, "B", "South", 1)]
        sem2 = self.build([s1_run, s2_run, prior_year], entries, semester_number=2)
        self.assertEqual([item["id"] for item in sem2["entries"]], ["s2-entry"])
        sem1 = self.build([s1_run, s2_run, prior_year], entries, semester_number=1)
        self.assertEqual([item["id"] for item in sem1["entries"]], ["s1-entry"])
        self.assertEqual(sem1["semester_number"], 1)

    def test_year_switch_has_empty_state_data_and_does_not_fall_back_to_another_year(self):
        result = self.build([run("different-year", "2026-05-01", [S1], semester=2, year_id="year-other")],
                            [entry("other", "different-year", S1, "A", "North", 1)], semester_number=2)
        self.assertEqual(result["entries"], [])
        self.assertEqual(result["selected_run_ids"], [])

    def test_latest_version_without_faculty_assignment_does_not_reveal_old_assignment(self):
        older = run("older", "2026-01-01", [S1], semester=2)
        newer = run("newer", "2026-02-01", [S1], semester=2)
        # The newest saved section version has no matching faculty entry.
        entries = [entry("older-entry", "older", S1, "A", "North", 1),
                   entry("unrelated", "newer", S1, "A", "North", 2)]
        entries[1]["entry_snapshot"]["faculty_id"] = "00000000-0000-4000-8000-000000000099"
        result = self.build([older, newer], entries, semester_number=2)
        self.assertEqual(result["entries"], [])
        self.assertEqual(result["selected_run_ids"], ["newer"])

    def test_historical_saved_run_inputs_are_not_mutated_by_filtering(self):
        historical = run("historical", "2026-01-01", [S1], semester=2)
        before = {key: value for key, value in historical.items()}
        self.build([historical], [entry("historical-entry", "historical", S1, "A", "North", 1)], semester_number=2)
        self.assertEqual(historical, before)

    def test_academic_session_year_of_study_and_semester_apply_together(self):
        target = run("target-period", "2026-03-01", [S1], semester=2, year_of_study=2)
        other_year = run("other-study-year", "2026-04-01", [S2], semester=2, year_of_study=3)
        other_semester = run("other-semester", "2026-05-01", [S3], semester=1, year_of_study=2)
        prior_session = run("prior-session", "2025-05-01", ["section-old"], semester=2, year_id="year-prior", year_of_study=2)
        rows = [entry("target-row", "target-period", S1, "Target", "North", 1, semester=2),
                entry("year-row", "other-study-year", S2, "Third year", "North", 1, semester=2, year_of_study=3),
                entry("semester-row", "other-semester", S3, "First semester", "North", 1, semester=1),
                entry("session-row", "prior-session", "section-old", "Old session", "North", 1, semester=2)]
        result = self.build([target, other_year, other_semester, prior_session], rows, semester_number=2, year_of_study=2)
        self.assertEqual([row["id"] for row in result["entries"]], ["target-row"])
        self.assertEqual(result["year_of_study"], 2)
        self.assertEqual(result["academic_year"]["id"], YEAR)

    def test_switching_year_of_study_and_session_has_no_cross_period_fallback(self):
        result = self.build([run("wrong-period", "2026-01-01", [S1], semester=2, year_of_study=3, year_id="year-other")],
                            [entry("wrong-period-entry", "wrong-period", S1, "A", "North", 1, semester=2, year_of_study=3)],
                            semester_number=2, year_of_study=2)
        self.assertEqual(result["entries"], [])
        self.assertEqual(result["selected_run_ids"], [])

    def test_reassigned_section_uses_only_latest_saved_version_for_each_faculty(self):
        first = run("version-1", "2026-01-01", [S1], semester=2, year_of_study=2, version=1)
        second = run("version-2", "2026-02-01", [S1], semester=2, year_of_study=2, version=2)
        rows = [entry("faculty-a-old", "version-1", S1, "A", "North", 1, semester=2, primary=FACULTY),
                entry("faculty-b-current", "version-2", S1, "A", "North", 2, semester=2, primary=FACULTY_B)]
        faculty_a = self.build([first, second], rows, semester_number=2, year_of_study=2, faculty_id=FACULTY)
        faculty_b = self.build([first, second], rows, semester_number=2, year_of_study=2, faculty_id=FACULTY_B)
        self.assertEqual(faculty_a["entries"], [])
        self.assertEqual(faculty_a["selected_run_ids"], ["version-2"])
        self.assertEqual([row["id"] for row in faculty_b["entries"]], ["faculty-b-current"])

    def test_assistant_faculty_receives_lab_from_latest_selected_run(self):
        latest = run("lab-version", "2026-06-01", [S1], semester=2, year_of_study=2, version=3)
        assistant = {"faculty_id": FACULTY_B, "faculty_name": "B. Faculty"}
        row = entry("assistant-lab", "lab-version", S1, "A", "North", 2, 2, "Lab", semester=2,
                    primary=FACULTY, assistants=[assistant])
        result = self.build([latest], [row], semester_number=2, year_of_study=2, faculty_id=FACULTY_B)
        self.assertEqual([item["id"] for item in result["entries"]], ["assistant-lab"])
        self.assertEqual(result["entries"][0]["faculty_role"], "Assistant Faculty")


if __name__ == "__main__":
    unittest.main()
