import unittest
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID
from unittest.mock import patch

from fastapi import HTTPException
from pydantic import ValidationError

from app.api.timetable import submit_administrator_feedback, submit_faculty_feedback
from app.core.auth import FacultyIdentity, get_faculty_identity
from app.schemas.timetable import TimetableCandidateFeedbackRequest
from app.services.timetable_feedback import list_faculty_feedback_candidates, submit_timetable_candidate_feedback


GROUP_ID = UUID("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")
FACULTY_ID = UUID("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb")
ADMIN_ID = UUID("cccccccc-cccc-4ccc-8ccc-cccccccccccc")
SIGNATURE = "a" * 64
FEATURES = {"section_daily_imbalance": 0.25, "faculty_daily_imbalance": 0.5}


class DatabaseError(Exception):
    def __init__(self, code, details):
        super().__init__(details)
        self.code = code
        self.details = details


class FeedbackQuery:
    def __init__(self, client, table):
        self.client = client
        self.table = table
        self.filters = []
        self.insert_payload = None
        self.row_limit = None

    def select(self, _columns):
        return self

    def eq(self, column, value):
        self.filters.append((column, value))
        return self

    def contains(self, column, values):
        self.filters.append((column, set(map(str, values))))
        return self

    def limit(self, count):
        self.row_limit = count
        return self

    def order(self, *_args, **_kwargs):
        return self

    def insert(self, payload):
        self.insert_payload = payload
        return self

    def execute(self):
        if self.client.select_error and self.insert_payload is None:
            raise self.client.select_error
        if self.insert_payload is not None:
            if self.client.insert_error:
                raise self.client.insert_error
            row = {**self.insert_payload, "id": "dddddddd-dddd-4ddd-8ddd-dddddddddddd", "submitted_at": "2026-12-30T12:00:00+00:00"}
            self.client.tables[self.table].append(row)
            return SimpleNamespace(data=[row])
        rows = [row for row in self.client.tables[self.table] if all(
            set(map(str, row.get(key, []))).issuperset(value) if isinstance(value, set)
            else str(row.get(key)) == str(value)
            for key, value in self.filters
        )]
        return SimpleNamespace(data=rows[:self.row_limit] if self.row_limit else rows)


class FeedbackClient:
    def __init__(self):
        self.tables = {
            "timetable_generation_candidates": [{
                "generation_group_id": str(GROUP_ID),
                "candidate_signature": SIGNATURE,
                "faculty_ids": [str(FACULTY_ID)],
                "feature_snapshot": FEATURES,
                "candidate_snapshot": {"entries": [{"faculty_id": str(FACULTY_ID), "subject_name": "Systems"}]},
                "created_at": "2026-12-30T12:00:00+00:00",
            }],
            "timetable_candidate_feedback": [],
        }
        self.select_error = None
        self.insert_error = None
        self.auth = SimpleNamespace(get_user=lambda _token: SimpleNamespace(user=SimpleNamespace(id=str(ADMIN_ID))))

    def table(self, name):
        return FeedbackQuery(self, name)


def feedback_request(**updates):
    values = {
        "generation_group_id": GROUP_ID,
        "candidate_signature": SIGNATURE,
        "rating": 4,
        "comments": "Useful preview",
        "categories": {"workload": "balanced"},
    }
    values.update(updates)
    return TimetableCandidateFeedbackRequest(**values)


class TimetableFeedbackTests(unittest.TestCase):
    def test_administrator_submission_derives_identity_and_copies_real_features(self):
        client = FeedbackClient()
        response = submit_administrator_feedback(
            feedback_request(), client,
            SimpleNamespace(scheme="Bearer", credentials="valid-token"),
        )
        row = client.tables["timetable_candidate_feedback"][0]
        self.assertEqual(response.reviewer_type, "administrator")
        self.assertEqual(row["reviewer_auth_user_id"], str(ADMIN_ID))
        self.assertIsNone(row["faculty_id"])
        self.assertEqual(row["feature_snapshot"], FEATURES)
        self.assertEqual(row["rubric_version"], "v1")

    def test_verified_faculty_submission_uses_mapped_faculty_identity(self):
        client = FeedbackClient()
        identity = FacultyIdentity(client=client, auth_user_id=FACULTY_ID, faculty_id=FACULTY_ID)
        response = submit_faculty_feedback(feedback_request(), identity)
        row = client.tables["timetable_candidate_feedback"][0]
        self.assertEqual(response.reviewer_type, "faculty")
        self.assertEqual(row["reviewer_auth_user_id"], str(FACULTY_ID))
        self.assertEqual(row["faculty_id"], str(FACULTY_ID))

    def test_unmapped_faculty_is_rejected_by_identity_dependency(self):
        with patch("app.core.auth.settings.require_supabase", return_value=("https://example.test", "key")), \
                patch("app.core.auth.create_client") as create_client:
            client = FeedbackClient()
            client.auth.get_user = lambda _token: SimpleNamespace(user=SimpleNamespace(id=str(FACULTY_ID)))
            client.postgrest = SimpleNamespace(auth=lambda _token: None)
            client.table = lambda name: SimpleNamespace(
                select=lambda _columns: SimpleNamespace(
                    eq=lambda *_args: SimpleNamespace(limit=lambda _count: SimpleNamespace(execute=lambda: SimpleNamespace(data=[])))
                )
            )
            create_client.return_value = client
            with self.assertRaises(HTTPException) as raised:
                get_faculty_identity(SimpleNamespace(scheme="Bearer", credentials="faculty-token"))
        self.assertEqual(raised.exception.status_code, 403)

    def test_invalid_rating_is_rejected(self):
        with self.assertRaises(ValidationError):
            feedback_request(rating=6)

    def test_non_finite_structured_category_is_rejected(self):
        with self.assertRaises(ValidationError):
            feedback_request(categories={"workload": float("nan")})

    def test_client_cannot_spoof_reviewer_identity_or_type(self):
        with self.assertRaises(ValidationError):
            feedback_request(reviewer_auth_user_id=str(ADMIN_ID))
        with self.assertRaises(ValidationError):
            feedback_request(reviewer_type="administrator")

    def test_invalid_candidate_reference_is_rejected(self):
        with self.assertRaises(HTTPException) as raised:
            submit_timetable_candidate_feedback(
                FeedbackClient(), generation_group_id=GROUP_ID, candidate_signature="b" * 64,
                reviewer_auth_user_id=ADMIN_ID, reviewer_type="administrator", rating=4,
                comments=None, categories={},
            )
        self.assertEqual(raised.exception.status_code, 404)

    def test_faculty_cannot_rate_candidate_outside_their_timetable(self):
        with self.assertRaises(HTTPException) as raised:
            submit_timetable_candidate_feedback(
                FeedbackClient(), generation_group_id=GROUP_ID, candidate_signature=SIGNATURE,
                reviewer_auth_user_id=FACULTY_ID, reviewer_type="faculty", faculty_id=UUID(int=9),
                rating=4, comments=None, categories={},
            )
        self.assertEqual(raised.exception.status_code, 403)

    def test_faculty_candidate_list_is_filtered_to_verified_mapping_and_includes_preview(self):
        candidates = list_faculty_feedback_candidates(FeedbackClient(), FACULTY_ID)
        self.assertEqual(len(candidates), 1)
        self.assertEqual(candidates[0]["generation_group_id"], str(GROUP_ID))
        self.assertEqual(candidates[0]["entries"][0]["faculty_id"], str(FACULTY_ID))

    def test_duplicate_feedback_returns_conflict(self):
        client = FeedbackClient()
        client.insert_error = DatabaseError("23505", "duplicate")
        with self.assertRaises(HTTPException) as raised:
            submit_timetable_candidate_feedback(
                client, generation_group_id=GROUP_ID, candidate_signature=SIGNATURE,
                reviewer_auth_user_id=ADMIN_ID, reviewer_type="administrator", rating=4,
                comments=None, categories={},
            )
        self.assertEqual(raised.exception.status_code, 409)

    def test_database_rls_denial_is_not_treated_as_success(self):
        client = FeedbackClient()
        client.insert_error = DatabaseError("42501", "row-level security policy")
        with self.assertRaises(HTTPException) as raised:
            submit_timetable_candidate_feedback(
                client, generation_group_id=GROUP_ID, candidate_signature=SIGNATURE,
                reviewer_auth_user_id=ADMIN_ID, reviewer_type="administrator", rating=4,
                comments=None, categories={},
            )
        self.assertEqual(raised.exception.status_code, 403)

    def test_migration_enforces_reviewer_rls_candidate_scope_and_generated_snapshot(self):
        migration = Path(__file__).parents[1] / "migrations" / "20261230_timetable_candidate_feedback.sql"
        sql = migration.read_text(encoding="utf-8").lower()
        self.assertIn("reviewer_auth_user_id = auth.uid()", sql)
        self.assertIn("mapping.faculty_id = timetable_candidate_feedback.faculty_id", sql)
        self.assertIn("candidate.faculty_ids @> array[timetable_candidate_feedback.faculty_id]::uuid[]", sql)
        self.assertIn("before insert on public.timetable_candidate_feedback", sql)
        self.assertIn("new.feature_snapshot := registered_features", sql)
        self.assertIn("unique (generation_group_id, candidate_signature, reviewer_auth_user_id)", sql)

    def test_forward_upgrade_documents_candidate_wide_visibility_and_guards_objects(self):
        migration = Path(__file__).parents[1] / "migrations" / "20261231_timetable_feedback_upgrade_and_migration_safety.sql"
        sql = migration.read_text(encoding="utf-8").lower()
        self.assertIn("if not exists (", sql)
        self.assertIn("from pg_trigger", sql)
        self.assertIn("from pg_policies", sql)
        self.assertIn("comment on column public.timetable_generation_candidates.candidate_snapshot", sql)
        self.assertIn("complete preview only when their faculty id appears", sql)
        self.assertNotIn("drop trigger", sql)
        self.assertNotIn("drop policy", sql)

    def test_migration_prerequisites_document_external_baseline_schema(self):
        readme = Path(__file__).parents[1] / "migrations" / "README.md"
        text = readme.read_text(encoding="utf-8").lower()
        self.assertIn("does not contain a baseline schema migration", text)
        self.assertIn("public.faculty(id uuid)", text)
        self.assertIn("public.admin_users(user_id uuid)", text)


if __name__ == "__main__":
    unittest.main()
