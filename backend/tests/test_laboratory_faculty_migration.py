from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from fastapi import HTTPException

from app.core.auth import get_admin_supabase_client
from app.api.laboratory_faculty import LaboratoryFacultyAssignmentInput


MIGRATION = (
    Path(__file__).resolve().parents[1]
    / "migrations"
    / "20270104_laboratory_faculty_assignments.sql"
).read_text(encoding="utf-8")


class _AdminQuery:
    def select(self, _columns):
        return self

    def eq(self, _column, _value):
        return self

    def limit(self, _count):
        return self

    def execute(self):
        return SimpleNamespace(data=[{"user_id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}])


class _AuthenticatedClient:
    def __init__(self):
        self.token = None
        self.postgrest = SimpleNamespace(auth=self._set_token)
        self.auth = SimpleNamespace(get_user=lambda token: SimpleNamespace(
            user=SimpleNamespace(id="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")
        ))

    def _set_token(self, token):
        self.token = token

    def table(self, _name):
        return _AdminQuery()


class LaboratoryFacultyMigrationTests(unittest.TestCase):
    def test_admin_dependency_applies_verified_request_jwt_to_rpc_client(self):
        client = _AuthenticatedClient()
        credentials = SimpleNamespace(scheme="Bearer", credentials="verified-admin-jwt")
        with patch("app.core.auth.settings.require_supabase", return_value=("https://example.test", "publishable-key")), \
                patch("app.core.auth.create_client", return_value=client):
            resolved = get_admin_supabase_client(credentials)

        self.assertIs(resolved, client)
        self.assertEqual(resolved.token, "verified-admin-jwt")

    def test_admin_dependency_rejects_user_missing_from_admin_users(self):
        client = _AuthenticatedClient()
        client.table = lambda _name: type("NoAdminQuery", (), {
            "select": lambda self, _columns: self,
            "eq": lambda self, _column, _value: self,
            "limit": lambda self, _count: self,
            "execute": lambda self: SimpleNamespace(data=[]),
        })()
        credentials = SimpleNamespace(scheme="Bearer", credentials="verified-non-admin-jwt")
        with patch("app.core.auth.settings.require_supabase", return_value=("https://example.test", "publishable-key")), \
                patch("app.core.auth.create_client", return_value=client):
            with self.assertRaises(HTTPException) as caught:
                get_admin_supabase_client(credentials)
        self.assertEqual(caught.exception.status_code, 403)

    def test_assignment_request_does_not_accept_client_supplied_identity(self):
        with self.assertRaises(Exception):
            LaboratoryFacultyAssignmentInput.model_validate({
            "branch_id": "11111111-1111-4111-8111-111111111111",
            "section_id": "22222222-2222-4222-8222-222222222222",
            "subject_id": "33333333-3333-4333-8333-333333333333",
            "primary_faculty_id": "55555555-5555-4555-8555-555555555555",
            "assistant_faculty_ids": ["66666666-6666-4666-8666-666666666666"],
            "user_id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            })

    def test_migration_preflights_each_existing_column_used_by_the_function(self):
        for table, column in (
        ("class_sections", "id"), ("class_sections", "branch_id"),
        ("class_sections", "year_of_study"), ("class_sections", "semester_number"),
        ("subjects", "id"), ("subjects", "branch_id"),
        ("subjects", "year_of_study"), ("subjects", "semester_number"),
        ("subjects", "subject_type"), ("subjects", "activity_type"),
        ("faculty", "id"), ("faculty", "is_active"),
        ("faculty_branches", "faculty_id"), ("faculty_branches", "branch_id"),
        ("admin_users", "user_id"),
        ):
            self.assertIn(f"table_name='{table}' AND column_name='{column}'", MIGRATION)

    def test_migration_keeps_admin_auth_null_safe_role_checks_and_privilege_boundaries(self):
        for fragment in (
            "IF auth.uid() IS NULL OR NOT EXISTS",
            "admin.user_id = auth.uid()",
            "v_branch_id IS DISTINCT FROM v_subject_branch_id",
            "v_section_year IS DISTINCT FROM v_subject_year",
            "v_section_semester IS DISTINCT FROM v_subject_semester",
            "v_subject_type <> 'lab' OR v_activity_type <> 'normal'",
            "faculty.is_active IS TRUE AND eligibility.branch_id = v_branch_id",
            "SECURITY DEFINER",
            "SET search_path = pg_catalog, pg_temp",
            "OWNER TO postgres",
            "REVOKE ALL ON TABLE public.laboratory_faculty_assignments FROM PUBLIC, anon, authenticated",
            "REVOKE ALL ON TABLE public.laboratory_assistant_faculty FROM PUBLIC, anon, authenticated",
            "GRANT SELECT ON public.laboratory_faculty_assignments, public.laboratory_assistant_faculty TO authenticated",
            "REVOKE ALL ON FUNCTION public.save_laboratory_faculty_assignment",
            "GRANT EXECUTE ON FUNCTION public.save_laboratory_faculty_assignment",
            "DELETE FROM public.laboratory_assistant_faculty WHERE assignment_id = v_assignment_id",
            "ON CONFLICT (section_id, subject_id) DO UPDATE",
        ):
            self.assertIn(fragment, MIGRATION)

