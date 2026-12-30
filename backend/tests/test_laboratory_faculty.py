import unittest
from types import SimpleNamespace
from uuid import UUID

from fastapi import HTTPException
from pydantic import ValidationError

from app.api.laboratory_faculty import LaboratoryFacultyAssignmentInput
from app.services.laboratory_faculty import save_laboratory_faculty_assignment


BRANCH = UUID("11111111-1111-4111-8111-111111111111")
SECTION = UUID("22222222-2222-4222-8222-222222222222")
LAB = UUID("33333333-3333-4333-8333-333333333333")
THEORY = UUID("44444444-4444-4444-8444-444444444444")
PRIMARY = UUID("55555555-5555-4555-8555-555555555555")
ASSISTANT = UUID("66666666-6666-4666-8666-666666666666")
ASSISTANT_2 = UUID("77777777-7777-4777-8777-777777777777")
INACTIVE = UUID("88888888-8888-4888-8888-888888888888")
UNKNOWN = UUID("99999999-9999-4999-8999-999999999999")


class Query:
    def __init__(self, client, table):
        self.client, self.table = client, table
        self.filters = []
        self.single = False

    def select(self, _columns): return self
    def eq(self, key, value): self.filters.append((key, str(value))); return self
    def in_(self, key, values): self.filters.append((key, {str(value) for value in values})); return self
    def maybe_single(self): self.single = True; return self

    def execute(self):
        rows = [row for row in self.client.rows[self.table] if all(
            str(row.get(key)) in value if isinstance(value, set) else str(row.get(key)) == value
            for key, value in self.filters
        )]
        return SimpleNamespace(data=(rows[0] if rows else None) if self.single else rows)


class Client:
    def __init__(self):
        self.rows = {
            "class_sections": [{"id": str(SECTION), "branch_id": str(BRANCH), "year_of_study": 3, "semester_number": 1}],
            "subjects": [
                {"id": str(LAB), "branch_id": str(BRANCH), "year_of_study": 3, "semester_number": 1, "subject_type": "lab", "activity_type": "normal"},
                {"id": str(THEORY), "branch_id": str(BRANCH), "year_of_study": 3, "semester_number": 1, "subject_type": "theory", "activity_type": "normal"},
            ],
            "faculty": [
                {"id": str(PRIMARY), "is_active": True}, {"id": str(ASSISTANT), "is_active": True},
                {"id": str(ASSISTANT_2), "is_active": True}, {"id": str(INACTIVE), "is_active": False},
            ],
            "faculty_branches": [{"faculty_id": str(value), "branch_id": str(BRANCH)} for value in (PRIMARY, ASSISTANT, ASSISTANT_2, INACTIVE)],
        }
        self.rpc_calls = []

    def table(self, name): return Query(self, name)

    def rpc(self, name, payload):
        self.rpc_calls.append((name, payload))
        return SimpleNamespace(execute=lambda: SimpleNamespace(data="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"))


class LaboratoryFacultyTests(unittest.TestCase):
    def request(self, **changes):
        values = {"branch_id": BRANCH, "section_id": SECTION, "subject_id": LAB,
                  "primary_faculty_id": PRIMARY, "assistant_faculty_ids": [ASSISTANT]}
        values.update(changes)
        return LaboratoryFacultyAssignmentInput(**values)

    def test_assigns_one_primary_and_multiple_assistants(self):
        client = Client()
        request = self.request(assistant_faculty_ids=[ASSISTANT, ASSISTANT_2])
        result = save_laboratory_faculty_assignment(client, request.branch_id, request.section_id, request.subject_id, request.primary_faculty_id, request.assistant_faculty_ids)
        self.assertEqual(result, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")
        self.assertEqual(client.rpc_calls[0][1]["p_assistant_faculty_ids"], [str(ASSISTANT), str(ASSISTANT_2)])

    def test_rejects_duplicate_assistant_and_primary_as_assistant(self):
        with self.assertRaises(ValidationError):
            self.request(assistant_faculty_ids=[ASSISTANT, ASSISTANT])
        with self.assertRaises(ValidationError):
            self.request(assistant_faculty_ids=[PRIMARY])

    def test_requires_at_least_one_assistant(self):
        with self.assertRaises(ValidationError):
            self.request(assistant_faculty_ids=[])
        with self.assertRaises(HTTPException) as caught:
            save_laboratory_faculty_assignment(Client(), BRANCH, SECTION, LAB, PRIMARY, [])
        self.assertEqual(caught.exception.status_code, 422)

    def test_rejects_inactive_or_invalid_faculty(self):
        for member in (INACTIVE, UNKNOWN):
            with self.assertRaises(HTTPException) as caught:
                save_laboratory_faculty_assignment(Client(), BRANCH, SECTION, LAB, PRIMARY, [member])
            self.assertEqual(caught.exception.status_code, 422)

    def test_rejects_active_faculty_without_section_branch_eligibility(self):
        client = Client()
        client.rows["faculty_branches"] = [
            row for row in client.rows["faculty_branches"] if row["faculty_id"] != str(ASSISTANT)
        ]
        with self.assertRaises(HTTPException) as caught:
            save_laboratory_faculty_assignment(client, BRANCH, SECTION, LAB, PRIMARY, [ASSISTANT])
        self.assertEqual(caught.exception.status_code, 422)

    def test_rejects_theory_subject_and_wrong_section_offering(self):
        with self.assertRaises(HTTPException) as caught:
            save_laboratory_faculty_assignment(Client(), BRANCH, SECTION, THEORY, PRIMARY, [ASSISTANT])
        self.assertEqual(caught.exception.status_code, 422)
        non_normal = Client()
        non_normal.rows["subjects"][0]["activity_type"] = "library"
        with self.assertRaises(HTTPException) as caught:
            save_laboratory_faculty_assignment(non_normal, BRANCH, SECTION, LAB, PRIMARY, [ASSISTANT])
        self.assertEqual(caught.exception.status_code, 422)
        with self.assertRaises(HTTPException) as caught:
            save_laboratory_faculty_assignment(Client(), BRANCH, SECTION, UUID("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"), PRIMARY, [ASSISTANT])
        self.assertEqual(caught.exception.status_code, 422)

    def test_update_replaces_primary_and_assistant_list_atomically_through_rpc(self):
        client = Client()
        save_laboratory_faculty_assignment(client, BRANCH, SECTION, LAB, PRIMARY, [ASSISTANT, ASSISTANT_2])
        save_laboratory_faculty_assignment(client, BRANCH, SECTION, LAB, ASSISTANT, [PRIMARY])
        self.assertEqual(len(client.rpc_calls), 2)
        self.assertEqual(client.rpc_calls[1][1]["p_primary_faculty_id"], str(ASSISTANT))
        self.assertEqual(client.rpc_calls[1][1]["p_assistant_faculty_ids"], [str(PRIMARY)])


if __name__ == "__main__":
    unittest.main()
