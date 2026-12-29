import unittest
from unittest.mock import patch

from app.services import timetable_quality


class TimetableQualityTests(unittest.TestCase):
    def test_quality_features_measure_daily_load_gaps_repeats_and_edges(self):
        sections = [{"id": "section-a"}]
        slots = [
            {"day_of_week": day, "slot_order": period, "period_number": period}
            for day in (1, 2) for period in range(1, 5)
        ]
        entries = [
            {"section_id": "section-a", "subject_id": "subject-a", "faculty_id": "faculty-a", "classroom_id": "room-a", "day_of_week": 1, "period_number": 1, "period_count": 1},
            {"section_id": "section-a", "subject_id": "subject-a", "faculty_id": "faculty-a", "classroom_id": "room-a", "day_of_week": 1, "period_number": 3, "period_count": 1},
            {"section_id": "section-a", "subject_id": "subject-b", "faculty_id": "faculty-a", "classroom_id": "room-a", "day_of_week": 2, "period_number": 1, "period_count": 1},
        ]

        features = timetable_quality.extract_quality_features(entries, sections, slots)

        self.assertAlmostEqual(features["section_gaps"], 0.5)
        self.assertAlmostEqual(features["faculty_idle_gaps"], 0.5)
        self.assertAlmostEqual(features["repeated_subject_same_day"], 1 / 3)
        self.assertAlmostEqual(features["early_period_use"], 2 / 3)
        self.assertEqual(features["late_period_use"], 0.0)
        self.assertTrue(all(0.0 <= value <= 1.0 for value in features.values()))

    def test_rule_score_is_transparent_and_bounded(self):
        clean_score, clean_penalties = timetable_quality.rule_based_score({name: 0.0 for name in timetable_quality.QUALITY_WEIGHTS})
        worst_score, worst_penalties = timetable_quality.rule_based_score({name: 1.0 for name in timetable_quality.QUALITY_WEIGHTS})

        self.assertEqual(clean_score, 100.0)
        self.assertEqual(sum(clean_penalties.values()), 0.0)
        self.assertEqual(worst_score, 0.0)
        self.assertAlmostEqual(sum(worst_penalties.values()), 100.0)

    def test_one_multi_period_block_is_one_subject_session(self):
        entries = [{
            "section_id": "section-a", "subject_id": "lab-a", "faculty_id": "faculty-a",
            "classroom_id": "lab-room", "day_of_week": 1, "period_number": 1, "period_count": 3,
        }]
        slots = [{"day_of_week": 1, "slot_order": n, "period_number": n} for n in range(1, 5)]

        features = timetable_quality.extract_quality_features(entries, [{"id": "section-a"}], slots)
        _index, metadata = timetable_quality.rank_timetable_candidates([entries], [{"id": "section-a"}], slots)

        self.assertEqual(features["repeated_subject_same_day"], 0.0)
        self.assertGreaterEqual(metadata["score"], 0)
        self.assertLessEqual(metadata["score"], 100)

    def test_two_separate_same_subject_sessions_on_one_day_are_repeated(self):
        entries = [
            {"section_id": "section-a", "subject_id": "subject-a", "faculty_id": "faculty-a", "classroom_id": "room-a", "day_of_week": 1, "period_number": n, "period_count": 1}
            for n in (1, 3)
        ]
        slots = [{"day_of_week": 1, "slot_order": n, "period_number": n} for n in range(1, 5)]

        features = timetable_quality.extract_quality_features(entries, [{"id": "section-a"}], slots)

        self.assertEqual(features["repeated_subject_same_day"], 0.5)

    def test_unmappable_period_is_rejected(self):
        entry = {"section_id": "s", "subject_id": "x", "faculty_id": "f", "classroom_id": "r", "day_of_week": 1, "period_number": 5, "period_count": 1}
        slots = [{"day_of_week": 1, "slot_order": 1, "period_number": 1}]

        with self.assertRaises(timetable_quality.TimetableQualityError):
            timetable_quality.extract_quality_features([entry], [{"id": "s"}], slots)

    def test_invalid_day_is_rejected(self):
        entry = {"section_id": "s", "subject_id": "x", "faculty_id": "f", "classroom_id": "r", "day_of_week": 2, "period_number": 1, "period_count": 1}
        slots = [{"day_of_week": 1, "slot_order": 1, "period_number": 1}]

        with self.assertRaises(timetable_quality.TimetableQualityError):
            timetable_quality.extract_quality_features([entry], [{"id": "s"}], slots)

    def test_truncated_session_periods_are_rejected(self):
        entry = {"section_id": "s", "subject_id": "lab", "faculty_id": "f", "classroom_id": "r", "day_of_week": 1, "period_number": 3, "period_count": 3}
        slots = [{"day_of_week": 1, "slot_order": n, "period_number": n} for n in range(1, 5)]

        with self.assertRaises(timetable_quality.TimetableQualityError):
            timetable_quality.extract_quality_features([entry], [{"id": "s"}], slots)

    def test_missing_required_placement_data_is_rejected(self):
        valid = {"section_id": "s", "subject_id": "x", "faculty_id": "f", "classroom_id": "r", "day_of_week": 1, "period_number": 1, "period_count": 1}
        slots = [{"day_of_week": 1, "slot_order": 1, "period_number": 1}]

        for missing_field in ("section_id", "subject_id", "faculty_id", "classroom_id"):
            with self.subTest(field=missing_field):
                entry = {**valid, missing_field: None}
                with self.assertRaises(timetable_quality.TimetableQualityError):
                    timetable_quality.extract_quality_features([entry], [{"id": "s"}], slots)

    def test_feature_extraction_failure_rejects_only_unscorable_candidate(self):
        original_extract = timetable_quality.extract_quality_features
        candidate = [{"section_id": "s", "subject_id": "x", "faculty_id": "f", "classroom_id": "r", "day_of_week": 1, "period_number": 1, "period_count": 1}]
        calls = [0]

        def fail_then_extract(*args):
            calls[0] += 1
            if calls[0] == 1:
                raise RuntimeError("bad candidate")
            return original_extract(*args)

        with patch.object(timetable_quality, "extract_quality_features", side_effect=fail_then_extract):
            index, metadata = timetable_quality.rank_timetable_candidates(
                [candidate, candidate], [{"id": "s"}], [{"day_of_week": 1, "slot_order": 1, "period_number": 1}],
                deadline=float("inf"),
            )

        self.assertEqual(index, 1)
        self.assertEqual(metadata["validated_candidate_count"], 1)

    def test_all_feature_extraction_failures_raise_controlled_quality_error(self):
        with patch.object(timetable_quality, "extract_quality_features", side_effect=RuntimeError("broken data")):
            with self.assertRaises(timetable_quality.TimetableQualityError):
                timetable_quality.rank_timetable_candidates(
                    [[{}]], [{"id": "s"}], [], deadline=float("inf"),
                )

    def test_random_forest_predictions_can_override_rule_order(self):
        class ChosenModel:
            def predict(self, _features):
                return [99.0, 1.0]

        with patch.object(timetable_quality, "extract_quality_features", side_effect=[
            {name: 1.0 for name in timetable_quality.QUALITY_WEIGHTS},
            {name: 0.0 for name in timetable_quality.QUALITY_WEIGHTS},
        ]), patch.object(timetable_quality, "train_feedback_model", return_value=timetable_quality.FeedbackTrainingResult(
            ChosenModel(), {"status": "activated", "reason": "evaluation_passed", "model_version": "feedback-rf-v1-test", "dataset_size": 30, "training_candidates": 22, "test_candidates": 8, "metrics": {}, "training_seconds": 0.01, "aggregation_strategy": "test"},
        )):
            index, metadata = timetable_quality.rank_timetable_candidates(
                [[{}], [{}]], [], [], deadline=float("inf"),
                client=object(),
            )

        self.assertEqual(index, 0)
        self.assertLess(metadata["rule_score"], 1)
        self.assertEqual(metadata["ranking_method"], "random_forest_genuine_feedback")

    def test_model_that_finishes_after_deadline_uses_rule_fallback(self):
        clock = [0.0]

        class UnusedModel:
            def predict(self, _features):
                raise AssertionError("prediction must not start after the deadline")

        def slow_training(_client):
            clock[0] = 2.0
            return timetable_quality.FeedbackTrainingResult(UnusedModel(), {
                "status": "activated", "reason": "evaluation_passed", "model_version": "v1", "dataset_size": 30,
                "training_candidates": 22, "test_candidates": 8, "metrics": {}, "training_seconds": 1.0,
                "aggregation_strategy": "test",
            })

        with patch.object(timetable_quality, "monotonic", side_effect=lambda: clock[0]), \
                patch.object(timetable_quality, "train_feedback_model", side_effect=slow_training):
            _index, metadata = timetable_quality.rank_timetable_candidates(
                [[{"section_id": "s", "subject_id": "x", "faculty_id": "f", "classroom_id": "r", "day_of_week": 1, "period_number": 1, "period_count": 1}]],
                [{"id": "s"}], [{"day_of_week": 1, "slot_order": 1, "period_number": 1}], deadline=1.0, client=object(),
            )

        self.assertEqual(metadata["ranking_method"], "rule_based_training_exceeded_generation_deadline")

    def test_model_prediction_failure_uses_rule_based_fallback(self):
        class BrokenModel:
            def predict(self, _features):
                raise RuntimeError("simulated model failure")

        with patch.object(timetable_quality, "train_feedback_model", return_value=timetable_quality.FeedbackTrainingResult(
            BrokenModel(), {"status": "activated", "reason": "evaluation_passed", "model_version": "v1", "dataset_size": 30,
            "training_candidates": 22, "test_candidates": 8, "metrics": {}, "training_seconds": 0.01, "aggregation_strategy": "test"},
        )):
            index, metadata = timetable_quality.rank_timetable_candidates(
                [[{"section_id": "s", "subject_id": "x", "faculty_id": "f", "classroom_id": "r", "day_of_week": 1, "period_number": 1, "period_count": 1}]],
                [{"id": "s"}], [{"day_of_week": 1, "slot_order": 1, "period_number": 1}], client=object(),
            )

        self.assertEqual(index, 0)
        self.assertEqual(metadata["ranking_method"], "rule_based_feedback_model_prediction_failed")
        self.assertEqual(metadata["score"], metadata["rule_score"])
        self.assertEqual(metadata["training_status"], "fallback")
        self.assertEqual(metadata["training_note"], "model_prediction_failed")

    def test_training_failure_uses_rule_based_fallback(self):
        with patch.object(timetable_quality, "train_feedback_model", return_value=timetable_quality.FeedbackTrainingResult(
            None, {"status": "fallback", "reason": "insufficient_distinct_reviewed_candidates", "model_version": None,
                   "dataset_size": 0, "training_candidates": 0, "test_candidates": 0, "metrics": {}, "training_seconds": 0.0,
                   "aggregation_strategy": "test"},
        )):
            _index, metadata = timetable_quality.rank_timetable_candidates(
                [[{"section_id": "s", "subject_id": "x", "faculty_id": "f", "classroom_id": "r", "day_of_week": 1, "period_number": 1, "period_count": 1}]],
                [{"id": "s"}], [{"day_of_week": 1, "slot_order": 1, "period_number": 1}], client=object(),
            )

        self.assertEqual(metadata["ranking_method"], "rule_based_fallback")
        self.assertEqual(metadata["score"], metadata["rule_score"])


if __name__ == "__main__":
    unittest.main()
