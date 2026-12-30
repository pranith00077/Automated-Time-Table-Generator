import unittest
from pathlib import Path


MIGRATION = Path(__file__).resolve().parents[1] / "migrations" / "20270105_class_representative_coordinators.sql"


class CrcMigrationContractTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.sql = MIGRATION.read_text(encoding="utf-8").lower()

    def test_scope_is_unique_and_references_existing_records(self):
        self.assertIn("unique (branch_id, academic_year_id, semester_number)", self.sql)
        self.assertIn("references public.branches(id)", self.sql)
        self.assertIn("references public.academic_years(id)", self.sql)
        self.assertIn("references public.faculty(id)", self.sql)
        self.assertIn("check (semester_number in (1, 2))", self.sql)

    def test_admin_rpc_checks_authenticated_identity_and_active_faculty(self):
        self.assertIn("auth.uid() is null", self.sql)
        self.assertIn("admin.user_id = auth.uid()", self.sql)
        self.assertIn("faculty.is_active is true", self.sql)
        self.assertIn("grant execute on function public.set_class_representative_coordinator", self.sql)
        self.assertIn("to authenticated", self.sql)
        self.assertIn("revoke all on function public.set_class_representative_coordinator", self.sql)

    def test_assignment_requires_existing_explicit_faculty_branch_eligibility(self):
        self.assertIn("public.faculty_branches as eligibility", self.sql)
        self.assertIn("eligibility.faculty_id = p_faculty_id", self.sql)
        self.assertIn("eligibility.branch_id = p_branch_id", self.sql)
        self.assertIn("the selected faculty member is not eligible for this branch", self.sql)

    def test_assignment_requires_a_branch_section_for_the_global_academic_year(self):
        self.assertIn("public.class_sections as section", self.sql)
        self.assertIn("section.branch_id = p_branch_id", self.sql)
        self.assertIn("section.academic_year_id = p_academic_year_id", self.sql)
        self.assertIn("the selected academic year has no configured class sections for this branch", self.sql)

    def test_preflight_checks_columns_used_for_branch_and_year_validation(self):
        for table, column in (
            ("class_sections", "branch_id"),
            ("class_sections", "academic_year_id"),
            ("faculty_branches", "faculty_id"),
            ("faculty_branches", "branch_id"),
        ):
            self.assertIn(f"table_name = '{table}' and column_name = '{column}'", self.sql)

    def test_reassignment_is_atomic_and_removal_is_scope_and_owner_limited(self):
        self.assertIn("on conflict (branch_id, academic_year_id, semester_number)", self.sql)
        self.assertIn("do update set faculty_id = excluded.faculty_id", self.sql)
        self.assertIn("and assignment.faculty_id = p_faculty_id", self.sql)
        self.assertIn("where assignment.branch_id = p_branch_id", self.sql)
        self.assertIn("and assignment.academic_year_id = p_academic_year_id", self.sql)
        self.assertIn("and assignment.semester_number = p_semester_number", self.sql)
        self.assertIn("for select to authenticated", self.sql)

    def test_browser_roles_cannot_write_assignment_table_directly(self):
        self.assertIn("revoke all on table public.class_representative_coordinators from public, anon, authenticated", self.sql)
        self.assertIn("grant select on table public.class_representative_coordinators to authenticated", self.sql)


if __name__ == "__main__":
    unittest.main()
