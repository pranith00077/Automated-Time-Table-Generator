import unittest
from unittest.mock import patch
from uuid import UUID
from fastapi import HTTPException

from app.api.timetable import faculty_timetable, faculty_timetable_self
from app.core.auth import FacultyIdentity


class FacultyTimetableApiTests(unittest.TestCase):
    def test_self_timetable_uses_mapped_faculty_identity_and_has_no_faculty_id_parameter(self):
        faculty_id = UUID("00000000-0000-4000-8000-000000000002")
        identity = FacultyIdentity(
            client=object(),
            auth_user_id=UUID("00000000-0000-4000-8000-000000000001"),
            faculty_id=faculty_id,
        )
        year_id = UUID("00000000-0000-4000-8000-000000000003")
        with patch("app.api.timetable.get_authenticated_faculty_timetable", return_value={"entries": []}) as load:
            result = faculty_timetable_self(identity, year_id, 2, 2)
        self.assertEqual(result, {"entries": []})
        load.assert_called_once_with(identity.client, faculty_id, year_id, 2, 2)
        self.assertNotIn("faculty_id", faculty_timetable_self.__annotations__)
        self.assertIn("faculty_id", faculty_timetable.__annotations__)

    def test_administrator_view_keeps_branch_and_faculty_selection_with_all_period_filters(self):
        branch_id = UUID("00000000-0000-4000-8000-000000000004")
        year_id = UUID("00000000-0000-4000-8000-000000000003")
        faculty_id = UUID("00000000-0000-4000-8000-000000000002")
        client = object()
        with patch("app.api.timetable.get_faculty_timetable", return_value={"entries": []}) as load:
            faculty_timetable(client, branch_id, year_id, faculty_id, 2, 2)
        load.assert_called_once_with(client, branch_id, year_id, faculty_id, 2, 2)

    def test_administrator_period_filters_must_be_supplied_together(self):
        with self.assertRaises(HTTPException) as raised:
            faculty_timetable(object(), UUID("00000000-0000-4000-8000-000000000004"), None, None, 2, 2)
        self.assertEqual(raised.exception.status_code, 422)


if __name__ == "__main__":
    unittest.main()
