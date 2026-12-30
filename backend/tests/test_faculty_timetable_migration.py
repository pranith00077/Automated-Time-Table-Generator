import unittest
from pathlib import Path


class FacultyTimetableMigrationTests(unittest.TestCase):
    def test_scoped_read_functions_enforce_identity_and_all_period_filters_without_mutations(self):
        migration = (Path(__file__).parents[1] / "migrations" / "20270107_faculty_saved_timetable_read.sql").read_text(encoding="utf-8").lower()
        self.assertIn("auth.uid()", migration)
        self.assertIn("faculty_user_mappings", migration)
        self.assertIn("p_academic_year_id", migration)
        self.assertIn("p_year_of_study", migration)
        self.assertIn("p_semester_number", migration)
        self.assertIn("entry_snapshot->>'faculty_id'", migration)
        self.assertIn("assistant.value->>'faculty_id'", migration)
        self.assertIn("entry_snapshot->>'year_of_study'", migration)
        self.assertIn("entry_snapshot->>'semester_number'", migration)
        self.assertIn("member.is_active is true", migration)
        self.assertIn("p_academic_year_id is null", migration)
        self.assertIn("p_year_of_study is null", migration)
        self.assertIn("p_semester_number is null", migration)
        self.assertIn("revoke all on function", migration)
        self.assertIn("grant execute on function", migration)
        self.assertNotRegex(migration, r"(?im)^\s*(insert\s+into|update\s+public\.|delete\s+from)\b")

    def test_entries_and_year_options_are_derived_after_latest_per_section_selection(self):
        migration = (Path(__file__).parents[1] / "migrations" / "20270107_faculty_saved_timetable_read.sql").read_text(encoding="utf-8").lower()
        latest = migration.index("latest_section_versions as (")
        faculty_entries = migration.index("faculty_entries as (")
        self.assertLess(latest, faculty_entries)
        self.assertIn("distinct on (candidate.section_id)", migration)
        self.assertIn("candidate.created_at desc", migration)
        self.assertIn("candidate.version_number desc", migration)
        self.assertIn("candidate.run_id desc", migration)
        self.assertIn("from latest_section_versions as latest", migration[faculty_entries:])
        self.assertIn("from latest_assignments as assignment", migration)

    def test_functions_use_a_locked_search_path_and_authenticated_only_execute_grants(self):
        migration = (Path(__file__).parents[1] / "migrations" / "20270107_faculty_saved_timetable_read.sql").read_text(encoding="utf-8").lower()
        self.assertEqual(migration.count("set search_path = pg_catalog"), 2)
        self.assertEqual(migration.count("owner to postgres"), 2)
        self.assertIn("from public, anon", migration)
        self.assertIn("to authenticated", migration)
        self.assertNotIn("p_faculty_id", migration)


if __name__ == "__main__":
    unittest.main()
