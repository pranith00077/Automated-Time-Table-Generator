import unittest
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import HTTPException

from app.api.auth import current_identity


ADMIN_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
FACULTY_USER_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
FACULTY_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"


class IdentityQuery:
    def __init__(self, data):
        self.data = data
        self.filters = []
        self.maximum = None

    def select(self, _columns):
        return self

    def eq(self, key, value):
        self.filters.append((key, value))
        return self

    def limit(self, value):
        self.maximum = value
        return self

    def execute(self):
        rows = [row for row in self.data if all(str(row.get(key)) == str(value) for key, value in self.filters)]
        return SimpleNamespace(data=rows[:self.maximum] if self.maximum else rows)


class IdentityClient:
    def __init__(self, user_id, admins=None, mappings=None):
        self.auth = SimpleNamespace(get_user=lambda _token: SimpleNamespace(user=SimpleNamespace(id=user_id)))
        self.postgrest = SimpleNamespace(auth=lambda _token: None)
        self.tables = {"admin_users": admins or [], "faculty_user_mappings": mappings or []}

    def table(self, name):
        return IdentityQuery(self.tables[name])


class AuthIdentityApiTests(unittest.TestCase):
    def _resolve(self, user_id, admins=None, mappings=None):
        client = IdentityClient(user_id, admins, mappings)
        with patch("app.api.auth.settings.require_supabase", return_value=("https://example.test", "key")), \
                patch("app.api.auth.create_client", return_value=client):
            result = current_identity(SimpleNamespace(scheme="Bearer", credentials="verified-token"))
        return result

    def test_administrator_role_is_resolved_from_admin_users(self):
        identity = self._resolve(ADMIN_ID, admins=[{"user_id": ADMIN_ID}])
        self.assertEqual(identity, {"user_id": ADMIN_ID, "role": "administrator"})

    def test_faculty_role_is_resolved_from_authenticated_mapping(self):
        identity = self._resolve(FACULTY_USER_ID, mappings=[{"auth_user_id": FACULTY_USER_ID, "faculty_id": FACULTY_ID}])
        self.assertEqual(identity, {"user_id": FACULTY_USER_ID, "role": "faculty", "faculty_id": FACULTY_ID})

    def test_unmapped_user_is_denied(self):
        with self.assertRaises(HTTPException) as raised:
            self._resolve(FACULTY_USER_ID)
        self.assertEqual(raised.exception.status_code, 403)

    def test_invalid_token_is_not_assigned_a_role(self):
        client = IdentityClient(FACULTY_USER_ID)
        client.auth.get_user = lambda _token: (_ for _ in ()).throw(ValueError("invalid token"))
        with patch("app.api.auth.settings.require_supabase", return_value=("https://example.test", "key")), \
                patch("app.api.auth.create_client", return_value=client):
            with self.assertRaises(HTTPException) as raised:
                current_identity(SimpleNamespace(scheme="Bearer", credentials="invalid-token"))
        self.assertEqual(raised.exception.status_code, 401)

    def test_admin_role_takes_precedence_if_user_is_also_mapped_faculty(self):
        identity = self._resolve(
            FACULTY_USER_ID,
            admins=[{"user_id": FACULTY_USER_ID}],
            mappings=[{"auth_user_id": FACULTY_USER_ID, "faculty_id": FACULTY_ID}],
        )
        self.assertEqual(identity["role"], "administrator")
        self.assertNotIn("faculty_id", identity)


if __name__ == "__main__":
    unittest.main()
