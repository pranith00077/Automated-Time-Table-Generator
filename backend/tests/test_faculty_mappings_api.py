import unittest
from types import SimpleNamespace
from uuid import UUID

from fastapi import HTTPException
from pydantic import ValidationError

from app.api.faculty_mappings import (
    FacultyMappingInput,
    create_faculty_mapping,
    delete_faculty_mapping,
    list_faculty_mappings,
    update_faculty_mapping,
)


FACULTY_ID = UUID("11111111-1111-4111-8111-111111111111")
AUTH_USER_ID = UUID("22222222-2222-4222-8222-222222222222")
MAPPING_ID = UUID("33333333-3333-4333-8333-333333333333")


class DbError(Exception):
    def __init__(self, code):
        super().__init__("database constraint")
        self.code = code


class Query:
    def __init__(self, client, table):
        self.client = client
        self.table = table
        self.operation = "select"
        self.payload = None
        self.filters = []
        self.single_mode = False

    def select(self, _columns): return self
    def order(self, *_args, **_kwargs): return self
    def insert(self, payload): self.operation, self.payload = "insert", payload; return self
    def update(self, payload): self.operation, self.payload = "update", payload; return self
    def delete(self): self.operation = "delete"; return self
    def eq(self, key, value): self.filters.append((key, str(value))); return self
    def single(self): self.single_mode = True; return self
    def maybe_single(self): self.single_mode = True; return self

    def execute(self):
        if self.client.error:
            raise self.client.error
        rows = self.client.rows[self.table]
        matches = [row for row in rows if all(str(row.get(key)) == value for key, value in self.filters)]
        if self.operation == "insert":
            row = {**self.payload, "id": str(MAPPING_ID), "created_at": "2026-12-30T12:00:00+00:00"}
            rows.append(row)
            return SimpleNamespace(data=row if self.single_mode else [row])
        if self.operation == "update":
            for row in matches:
                row.update(self.payload)
            return SimpleNamespace(data=matches[0] if matches else None)
        if self.operation == "delete":
            for row in matches:
                rows.remove(row)
            return SimpleNamespace(data={"id": str(MAPPING_ID)} if matches else None)
        return SimpleNamespace(data=(rows[0] if rows else None) if self.single_mode else rows)


class Client:
    def __init__(self):
        self.error = None
        self.rows = {
            "faculty_user_mappings": [],
            "faculty": [{"id": str(FACULTY_ID), "full_name": "Faculty Example", "employee_code": "F-1", "is_active": True}],
        }

    def table(self, name): return Query(self, name)


class FacultyMappingsApiTests(unittest.TestCase):
    def test_request_rejects_client_supplied_administrator_identity(self):
        with self.assertRaises(ValidationError):
            FacultyMappingInput(faculty_id=FACULTY_ID, auth_user_id=AUTH_USER_ID, admin_user_id=AUTH_USER_ID)

    def test_admin_list_returns_mappings_and_existing_faculty_options(self):
        client = Client()
        client.rows["faculty_user_mappings"].append({
            "id": str(MAPPING_ID), "faculty_id": str(FACULTY_ID),
            "auth_user_id": str(AUTH_USER_ID), "created_at": "2026-12-30T12:00:00+00:00",
        })
        result = list_faculty_mappings(client)
        self.assertEqual(result.mappings[0].faculty_name, "Faculty Example")
        self.assertEqual(result.faculty[0]["id"], str(FACULTY_ID))

    def test_create_uses_only_mapping_ids_and_returns_faculty_label(self):
        client = Client()
        result = create_faculty_mapping(FacultyMappingInput(faculty_id=FACULTY_ID, auth_user_id=AUTH_USER_ID), client)
        self.assertEqual(result.auth_user_id, AUTH_USER_ID)
        self.assertEqual(result.faculty_name, "Faculty Example")
        self.assertEqual(client.rows["faculty_user_mappings"][0]["auth_user_id"], str(AUTH_USER_ID))

    def test_update_and_delete_existing_mapping(self):
        client = Client()
        client.rows["faculty_user_mappings"].append({
            "id": str(MAPPING_ID), "faculty_id": str(FACULTY_ID),
            "auth_user_id": str(AUTH_USER_ID), "created_at": "2026-12-30T12:00:00+00:00",
        })
        changed_user = UUID("44444444-4444-4444-8444-444444444444")
        result = update_faculty_mapping(MAPPING_ID, FacultyMappingInput(faculty_id=FACULTY_ID, auth_user_id=changed_user), client)
        self.assertEqual(result.auth_user_id, changed_user)
        self.assertEqual(delete_faculty_mapping(MAPPING_ID, client), {"deleted": True})
        self.assertEqual(client.rows["faculty_user_mappings"], [])

    def test_duplicate_constraints_return_conflict(self):
        client = Client()
        client.error = DbError("23505")
        with self.assertRaises(HTTPException) as caught:
            create_faculty_mapping(FacultyMappingInput(faculty_id=FACULTY_ID, auth_user_id=AUTH_USER_ID), client)
        self.assertEqual(caught.exception.status_code, 409)

    def test_foreign_key_rejects_nonexistent_auth_user_or_faculty(self):
        client = Client()
        client.error = DbError("23503")
        with self.assertRaises(HTTPException) as caught:
            create_faculty_mapping(FacultyMappingInput(faculty_id=FACULTY_ID, auth_user_id=AUTH_USER_ID), client)
        self.assertEqual(caught.exception.status_code, 422)

    def test_update_missing_mapping_returns_not_found(self):
        with self.assertRaises(HTTPException) as caught:
            update_faculty_mapping(MAPPING_ID, FacultyMappingInput(faculty_id=FACULTY_ID, auth_user_id=AUTH_USER_ID), Client())
        self.assertEqual(caught.exception.status_code, 404)


if __name__ == "__main__":
    unittest.main()
