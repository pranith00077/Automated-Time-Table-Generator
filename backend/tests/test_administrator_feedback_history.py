import unittest
from types import SimpleNamespace
from uuid import UUID

from fastapi import HTTPException

from app.services.timetable_feedback import list_administrator_feedback_history


GROUP = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
SIGNATURE = "a" * 64
BRANCH = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
FACULTY = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
AUTH_FACULTY = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
AUTH_ADMIN = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"


class Query:
    def __init__(self, client, table):
        self.client = client
        self.table = table
        self.offset = 0
        self.end = None
        self.filters = []

    def select(self, _columns): return self
    def order(self, *_args, **_kwargs): return self
    def range(self, start, end): self.offset, self.end = start, end; return self
    def in_(self, key, values): self.filters.append((key, set(map(str, values)))); return self

    def execute(self):
        if self.client.error:
            raise self.client.error
        rows = self.client.tables[self.table]
        for key, values in self.filters:
            rows = [row for row in rows if str(row.get(key)) in values]
        if self.end is not None:
            rows = rows[self.offset:self.end + 1]
        return SimpleNamespace(data=rows)


class Client:
    def __init__(self):
        self.error = None
        self.tables = {
            "timetable_candidate_feedback": [
                {
                    "id": "1", "generation_group_id": GROUP, "candidate_signature": SIGNATURE,
                    "reviewer_auth_user_id": AUTH_FACULTY, "reviewer_type": "faculty", "faculty_id": FACULTY,
                    "rating": 4, "comments": "Good balance", "categories": {"workload": "balanced"},
                    "feature_snapshot": {"faculty_daily_imbalance": 0.2}, "rubric_version": "v1",
                    "submitted_at": "2026-12-30T10:00:00+00:00",
                },
                {
                    "id": "2", "generation_group_id": GROUP, "candidate_signature": SIGNATURE,
                    "reviewer_auth_user_id": AUTH_ADMIN, "reviewer_type": "administrator", "faculty_id": None,
                    "rating": 5, "comments": None, "categories": {}, "feature_snapshot": {},
                    "rubric_version": "v1", "submitted_at": "2026-12-30T11:00:00+00:00",
                },
            ],
            "timetable_generation_candidates": [{
                "generation_group_id": GROUP, "candidate_signature": SIGNATURE,
                "candidate_snapshot": {"entries": [{"section_id": "section-1", "section_name": "A", "subject_name": "Math"}]},
                "created_at": "2026-12-30T09:00:00+00:00",
            }],
            "branches": [{"id": BRANCH, "code": "CSE", "name": "Computer Science"}],
            "class_sections": [{"id": "section-1", "branch_id": BRANCH}],
            "faculty": [{"id": FACULTY, "full_name": "Faculty Example", "employee_code": "F-1"}],
        }

    def table(self, name): return Query(self, name)


class AdministratorFeedbackHistoryTests(unittest.TestCase):
    def test_lists_admin_and_faculty_feedback_with_candidate_and_reviewer_details(self):
        history = list_administrator_feedback_history(Client())
        self.assertEqual(len(history["feedback"]), 2)
        faculty_feedback = next(row for row in history["feedback"] if row["reviewer_type"] == "faculty")
        self.assertEqual(faculty_feedback["reviewer_auth_user_id"], AUTH_FACULTY)
        self.assertEqual(faculty_feedback["reviewer_name"], "Faculty Example")
        self.assertEqual(faculty_feedback["categories"], {"workload": "balanced"})
        self.assertEqual(faculty_feedback["candidate"]["branch_id"], BRANCH)
        self.assertEqual(faculty_feedback["candidate"]["entries"][0]["subject_name"], "Math")
        self.assertEqual(history["branches"][0]["code"], "CSE")

    def test_branch_and_candidate_filters_only_return_matching_feedback(self):
        history = list_administrator_feedback_history(
            Client(), branch_id=UUID(BRANCH), generation_group_id=UUID(GROUP), candidate_signature=SIGNATURE,
        )
        self.assertEqual(len(history["feedback"]), 2)
        no_match = list_administrator_feedback_history(Client(), branch_id=UUID("ffffffff-ffff-4fff-8fff-ffffffffffff"))
        self.assertEqual(no_match["feedback"], [])

    def test_history_query_errors_return_service_unavailable(self):
        client = Client()
        client.error = RuntimeError("database unavailable")
        with self.assertRaises(HTTPException) as caught:
            list_administrator_feedback_history(client)
        self.assertEqual(caught.exception.status_code, 503)


if __name__ == "__main__":
    unittest.main()
