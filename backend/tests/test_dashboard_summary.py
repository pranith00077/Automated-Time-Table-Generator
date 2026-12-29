import unittest
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import HTTPException

from app.services.dashboard_summary import get_dashboard_summary
from app.services.timetable_quality import FeedbackTrainingResult, dashboard_feedback_model_status


BRANCH_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
BRANCH_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
GROUP_A = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
GROUP_B = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"


class Query:
    def __init__(self, client, table):
        self.client, self.table = client, table
        self.filters = []
        self.order_by = None
        self.descending = False
        self.maximum = None
        self.start, self.end = None, None
        self.head = False

    def select(self, *_columns, count=None, head=None):
        self.head = bool(head)
        return self

    def eq(self, key, value):
        self.filters.append((key, str(value)))
        return self

    def order(self, key, desc=False):
        self.order_by, self.descending = key, desc
        return self

    def limit(self, value):
        self.maximum = value
        return self

    def range(self, start, end):
        self.start, self.end = start, end
        return self

    def execute(self):
        if self.client.fail:
            raise RuntimeError("database unavailable")
        rows = [row for row in self.client.tables[self.table]
                if all(str(row.get(key)) == value for key, value in self.filters)]
        if self.order_by:
            rows.sort(key=lambda row: str(row.get(self.order_by) or ""), reverse=self.descending)
        count = len(rows)
        if self.start is not None:
            rows = rows[self.start:self.end + 1]
        if self.maximum is not None:
            rows = rows[:self.maximum]
        return SimpleNamespace(count=count, data=[] if self.head else rows)


class Client:
    def __init__(self):
        self.fail = False
        self.tables = {
            "branches": [{"id": BRANCH_A, "code": "CSE", "name": "Computer Science"}, {"id": BRANCH_B, "code": "ME", "name": "Mechanical"}],
            "faculty": [{"id": "f1"}, {"id": "f2"}, {"id": "f3"}],
            "subjects": [{"id": "s1", "branch_id": BRANCH_A}, {"id": "s2", "branch_id": BRANCH_A}, {"id": "s3", "branch_id": BRANCH_B}],
            "class_sections": [{"id": "c1", "branch_id": BRANCH_A}, {"id": "c2", "branch_id": BRANCH_B}],
            "classrooms": [{"id": "r1"}, {"id": "r2"}],
            "timetable_runs": [{"id": "t1", "run_name": "CSE schedule", "created_at": "2026-12-29T12:00:00Z", "status": "saved"}],
            "timetable_candidate_feedback": [
                {"id": "fb1", "generation_group_id": GROUP_A, "candidate_signature": "a" * 64, "reviewer_type": "faculty", "rating": 4, "submitted_at": "2026-12-29T11:00:00Z", "reviewer_auth_user_id": "private"},
                {"id": "fb2", "generation_group_id": GROUP_A, "candidate_signature": "a" * 64, "reviewer_type": "administrator", "rating": 5, "submitted_at": "2026-12-29T10:00:00Z"},
                {"id": "fb3", "generation_group_id": GROUP_B, "candidate_signature": "b" * 64, "reviewer_type": "faculty", "rating": 3, "submitted_at": "2026-12-29T09:00:00Z"},
            ],
            "faculty_branches": [{"faculty_id": "f1", "branch_id": BRANCH_A}, {"faculty_id": "f2", "branch_id": BRANCH_A}, {"faculty_id": "f2", "branch_id": BRANCH_B}],
            "timetable_generation_candidates": [
                {"generation_group_id": GROUP_A, "created_at": "2026-12-29T08:00:00Z"},
                {"generation_group_id": GROUP_A, "created_at": "2026-12-29T08:01:00Z"},
                {"generation_group_id": GROUP_B, "created_at": "2026-12-28T08:00:00Z"},
            ],
        }

    def table(self, name):
        return Query(self, name)


class DashboardSummaryTests(unittest.TestCase):
    def test_uses_exact_totals_branch_counts_and_recent_data_without_reviewer_identity(self):
        summary = get_dashboard_summary(Client())
        self.assertEqual(summary["stats"], {
            "faculty": 3, "subjects": 3, "sections": 2, "classrooms": 2,
            "saved_timetables": 1, "feedback_submissions": 3,
        })
        cse = next(branch for branch in summary["branches"] if branch["id"] == BRANCH_A)
        self.assertEqual((cse["faculty"], cse["subjects"], cse["sections"]), (2, 2, 1))
        self.assertEqual(len(summary["recent"]["generated"]), 2)
        self.assertEqual(summary["ml"]["distinct_reviewed_candidates"], 2)
        self.assertNotIn("reviewer_auth_user_id", summary["recent"]["feedback"][0])

    def test_database_failure_returns_safe_service_error(self):
        client = Client()
        client.fail = True
        with self.assertRaises(HTTPException) as raised:
            get_dashboard_summary(client)
        self.assertEqual(raised.exception.status_code, 503)
        self.assertEqual(raised.exception.detail, "Dashboard summary data could not be loaded.")

    def test_ml_status_never_claims_training_without_an_activated_model(self):
        with patch.dict("app.services.timetable_quality._FEEDBACK_MODEL_CACHE", {}, clear=True):
            status = dashboard_feedback_model_status()
        self.assertFalse(status["active"])
        self.assertEqual(status["status"], "rule_based_fallback")
        self.assertEqual(status["minimum_candidates"], 30)

    def test_ml_status_reports_cached_activation_and_falls_back_after_new_feedback(self):
        evaluated = "2026-12-29T10:00:00+00:00"
        result = FeedbackTrainingResult(object(), {
            "status": "active", "training_candidates": 35,
            "evaluated_at": evaluated, "reason": "evaluation_passed",
        })
        with patch.dict("app.services.timetable_quality._FEEDBACK_MODEL_CACHE", {"current": result}, clear=True):
            active = dashboard_feedback_model_status("2026-12-29T09:00:00+00:00")
            stale = dashboard_feedback_model_status("2026-12-29T11:00:00+00:00")
        self.assertTrue(active["active"])
        self.assertEqual(active["label"], "Feedback-trained Random Forest")
        self.assertFalse(stale["active"])
        self.assertEqual(stale["status"], "rule_based_fallback")


if __name__ == "__main__":
    unittest.main()
