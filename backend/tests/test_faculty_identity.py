from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from uuid import UUID

from fastapi import HTTPException

from app.core.auth import get_faculty_identity


AUTH_USER_ID = "11111111-1111-4111-8111-111111111111"
FACULTY_ID = "22222222-2222-4222-8222-222222222222"


class _Query:
    def __init__(self, rows):
        self.rows = rows
        self.filters = []
        self.limit_value = None

    def select(self, columns):
        self.columns = columns
        return self

    def eq(self, column, value):
        self.filters.append((column, value))
        return self

    def limit(self, value):
        self.limit_value = value
        return self

    def execute(self):
        return SimpleNamespace(data=self.rows)


class _Client:
    def __init__(self, rows, user_id=AUTH_USER_ID):
        self.auth = SimpleNamespace(get_user=lambda _token: SimpleNamespace(
            user=SimpleNamespace(id=user_id),
        ))
        self.postgrest_tokens = []
        self.postgrest = SimpleNamespace(auth=self.postgrest_tokens.append)
        self.query = _Query(rows)

    def table(self, name):
        self.table_name = name
        return self.query


class FacultyIdentityTests(unittest.TestCase):
    def _resolve(self, client, credentials=None):
        if credentials is None:
            credentials = SimpleNamespace(scheme="Bearer", credentials="signed-token")
        with patch("app.core.auth.settings.require_supabase", return_value=("https://example.invalid", "public-key")), \
                patch("app.core.auth.create_client", return_value=client):
            return get_faculty_identity(credentials)

    def test_valid_mapping_resolves_authenticated_faculty_and_applies_caller_jwt(self):
        client = _Client([{"faculty_id": FACULTY_ID, "auth_user_id": AUTH_USER_ID}])

        identity = self._resolve(client)

        self.assertEqual(identity.auth_user_id, UUID(AUTH_USER_ID))
        self.assertEqual(identity.faculty_id, UUID(FACULTY_ID))
        self.assertIs(identity.client, client)
        self.assertEqual(client.table_name, "faculty_user_mappings")
        self.assertEqual(client.query.filters, [("auth_user_id", AUTH_USER_ID)])
        self.assertEqual(client.query.limit_value, 2)
        self.assertEqual(client.postgrest_tokens, ["signed-token"])

    def test_unmapped_user_is_denied(self):
        with self.assertRaises(HTTPException) as caught:
            self._resolve(_Client([]))

        self.assertEqual(caught.exception.status_code, 403)

    def test_duplicate_mapping_rows_are_rejected_as_integrity_failure(self):
        rows = [
            {"faculty_id": FACULTY_ID, "auth_user_id": AUTH_USER_ID},
            {"faculty_id": "33333333-3333-4333-8333-333333333333", "auth_user_id": AUTH_USER_ID},
        ]

        with self.assertRaises(HTTPException) as caught:
            self._resolve(_Client(rows))

        self.assertEqual(caught.exception.status_code, 503)

    def test_missing_bearer_credentials_are_rejected(self):
        with self.assertRaises(HTTPException) as caught:
            self._resolve(_Client([]), SimpleNamespace(scheme="Bearer", credentials=""))

        self.assertEqual(caught.exception.status_code, 401)

    def test_migration_enforces_one_to_one_foreign_keys_and_admin_only_writes(self):
        migration_path = Path(__file__).resolve().parents[1] / "migrations" / "20261229_add_faculty_user_mappings.sql"
        migration = migration_path.read_text(encoding="utf-8").lower()

        self.assertIn("references public.faculty (id)", migration)
        self.assertIn("references auth.users (id)", migration)
        self.assertIn("unique (faculty_id)", migration)
        self.assertIn("unique (auth_user_id)", migration)
        self.assertIn("enable row level security", migration)
        self.assertIn("auth_user_id = auth.uid()", migration)
        self.assertIn("admins can add faculty user mappings", migration)
        self.assertIn("admins can update faculty user mappings", migration)
        self.assertIn("admins can delete faculty user mappings", migration)
        self.assertNotIn("create policy \"faculty can add", migration)
        self.assertNotIn("create policy \"faculty can update", migration)
        self.assertNotIn("create policy \"faculty can delete", migration)


if __name__ == "__main__":
    unittest.main()
