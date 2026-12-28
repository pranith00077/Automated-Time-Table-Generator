import unittest

from app.services.time_intervals import interval_fits, intervals_overlap
from app.services.saved_conflicts import cross_branch_resource_conflicts


class TimeIntervalTests(unittest.TestCase):
    def test_availability_matches_actual_clock_interval(self):
        cse = {"day_of_week": 1, "period_number": 2, "start_time": "10:00", "end_time": "11:00"}
        mechanical = {"day_of_week": 1, "period_number": 2, "start_time": "11:00", "end_time": "12:00"}
        available = {"day_of_week": 1, "start_time": "10:30", "end_time": "11:30"}
        self.assertFalse(interval_fits(cse, available))
        self.assertFalse(interval_fits(mechanical, available))
        self.assertTrue(interval_fits({**cse, "start_time": "10:30"}, available))

    def test_overlapping_and_touching_resource_intervals(self):
        cse = {"day_of_week": 1, "start_time": "10:00", "end_time": "11:00"}
        self.assertTrue(intervals_overlap(cse, {"day_of_week": 1, "start_time": "10:45", "end_time": "11:30"}))
        self.assertFalse(intervals_overlap(cse, {"day_of_week": 1, "start_time": "11:00", "end_time": "12:00"}))
        self.assertFalse(intervals_overlap(cse, {"day_of_week": 2, "start_time": "10:15", "end_time": "10:45"}))

    def test_shared_faculty_and_room_conflicts_compare_saved_branch_intervals(self):
        candidate = {"day_of_week": 1, "start_time": "10:30", "end_time": "11:30",
                     "faculty_id": "faculty-a", "classroom_id": "room-a"}
        saved = [
            {"day_of_week": 1, "start_time": "10:00", "end_time": "11:00",
             "faculty_id": "faculty-a", "classroom_id": None, "branch_id": "cse"},
            {"day_of_week": 1, "start_time": "11:30", "end_time": "12:30",
             "faculty_id": None, "classroom_id": "room-a", "branch_id": "me"},
        ]
        conflicts = cross_branch_resource_conflicts([candidate], saved)
        self.assertEqual([resource for _, _, resource in conflicts], ["faculty"])
        saved[1]["start_time"] = "11:00"
        self.assertEqual({resource for _, _, resource in cross_branch_resource_conflicts([candidate], saved)}, {"faculty", "classroom"})


if __name__ == "__main__":
    unittest.main()
