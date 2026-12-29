import unittest
from types import SimpleNamespace
from unittest.mock import patch
from uuid import UUID

from app.api.timetable import generate_preview
from app.schemas.timetable import TimetableGenerationRequest
from app.services import timetable_quality as quality


def feature_row(index=0):
    if not isinstance(index, int):
        index = sum(ord(character) for character in str(index))
    return {name: ((index * (position + 3)) % 97) / 96 for position, name in enumerate(quality.QUALITY_WEIGHTS)}


class Query:
    def __init__(self, client, table):
        self.client, self.table = client, table
        self.columns = ""
        self.group_ids = None
        self.start, self.end = 0, None

    def select(self, columns): self.columns = columns; return self
    def order(self, *_args, **_kwargs): return self
    def range(self, start, end): self.start, self.end = start, end; return self
    def in_(self, _column, values): self.group_ids = set(map(str, values)); return self

    def execute(self):
        if self.table == "timetable_candidate_feedback":
            self.client.last_feedback_select = self.columns
        rows = self.client.tables[self.table]
        if self.group_ids is not None:
            rows = [row for row in rows if str(row["generation_group_id"]) in self.group_ids]
        if self.end is not None:
            rows = rows[self.start:self.end + 1]
        return SimpleNamespace(data=rows)


class TrainingClient:
    def __init__(self, feedback, candidates):
        self.tables = {
            "timetable_candidate_feedback": feedback,
            "timetable_generation_candidates": candidates,
        }
        self.last_feedback_select = ""

    def table(self, name): return Query(self, name)


def make_feedback(key, reviewer, rating, categories=None, comments="ignored text"):
    return {
        "generation_group_id": f"group-{key}",
        "candidate_signature": f"signature-{key}",
        "reviewer_auth_user_id": reviewer,
        "rating": rating,
        "categories": categories or {},
        "comments": comments,
    }


def make_registered(key, features=None):
    return {
        "generation_group_id": f"group-{key}",
        "candidate_signature": f"signature-{key}",
        "feature_snapshot": feature_row(key) if features is None else features,
    }


class FeedbackTrainingTests(unittest.TestCase):
    def setUp(self):
        quality._FEEDBACK_MODEL_CACHE.clear()

    def tearDown(self):
        quality._FEEDBACK_MODEL_CACHE.clear()

    def test_insufficient_feedback_uses_rule_fallback_below_30_candidates(self):
        examples = [{"mean_rating": 3.0, "key": (str(i), "sig")} for i in range(29)]
        with patch.object(quality, "_feedback_training_examples", return_value=(examples, 0)):
            trained = quality.train_feedback_model(object())
        self.assertIsNone(trained.model)
        self.assertEqual(trained.metadata["reason"], "insufficient_distinct_reviewed_candidates")
        self.assertEqual(trained.metadata["dataset_size"], 29)

    def test_multiple_reviewers_average_per_candidate_and_categories_are_supplementary(self):
        feedback = [
            make_feedback("a", "reviewer-1", 1, {"section_distribution": "balanced", "schedule_gaps": "few"}),
            make_feedback("a", "reviewer-2", 5, {"section_distribution": "uneven", "schedule_gaps": "many"}),
            make_feedback("a", "reviewer-3", 3, {"section_distribution": "balanced"}),
        ]
        client = TrainingClient(feedback, [make_registered("a")])
        examples, invalid = quality._feedback_training_examples(client)
        self.assertEqual(invalid, 0)
        self.assertEqual(len(examples), 1)
        self.assertEqual(examples[0]["mean_rating"], 3.0)
        # Mean rating => 50; per-review category means average to 2/3, then get 20% weight.
        self.assertAlmostEqual(examples[0]["target"], 53.3333333333)
        self.assertEqual(examples[0]["features"], feature_row(0))
        self.assertNotIn("comments", client.last_feedback_select)

    def test_invalid_ratings_and_feature_snapshots_are_excluded(self):
        feedback = [
            make_feedback("valid", "r1", 4),
            make_feedback("bad-rating", "r2", 6),
            make_feedback("bad-features", "r3", 3),
        ]
        candidates = [make_registered("valid"), make_registered("bad-rating"), make_registered("bad-features", {"section_gaps": float("nan")})]
        examples, invalid = quality._feedback_training_examples(TrainingClient(feedback, candidates))
        self.assertEqual(len(examples), 1)
        self.assertEqual(examples[0]["mean_rating"], 4.0)
        self.assertEqual(invalid, 2)

    def test_no_rating_variation_blocks_training(self):
        examples = [{"mean_rating": 4.0, "key": (str(i), "sig")} for i in range(30)]
        with patch.object(quality, "_feedback_training_examples", return_value=(examples, 0)):
            trained = quality.train_feedback_model(object())
        self.assertIsNone(trained.model)
        self.assertEqual(trained.metadata["reason"], "insufficient_rating_variation")

    def test_evaluation_exception_does_not_activate_model(self):
        examples = [
            {"key": (str(i), "sig"), "features": feature_row(i), "target": float(i * 3 % 101), "mean_rating": 1.0 + (i % 5)}
            for i in range(40)
        ]
        with patch.object(quality, "_feedback_training_examples", return_value=(examples, 0)), \
                patch("sklearn.model_selection.train_test_split", side_effect=RuntimeError("evaluation unavailable")):
            trained = quality.train_feedback_model(object())
        self.assertIsNone(trained.model)
        self.assertEqual(trained.metadata["reason"], "model_training_or_evaluation_failed")

    def test_feedback_model_activates_only_after_beating_rule_baseline(self):
        examples = []
        for index in range(160):
            features = feature_row(index)
            rating = 5.0 if features["section_daily_imbalance"] < 0.5 else 1.0
            examples.append({
                "key": (f"group-{index}", f"signature-{index}"),
                "features": features,
                "target": (rating - 1.0) * 25.0,
                "mean_rating": rating,
            })
        with patch.object(quality, "_feedback_training_examples", return_value=(examples, 0)):
            trained = quality.train_feedback_model(object())
        self.assertIsNotNone(trained.model)
        self.assertEqual(trained.metadata["status"], "activated")
        self.assertTrue(trained.metadata["model_version"].startswith("feedback-rf-v1-"))
        self.assertEqual(trained.metadata["training_candidates"] + trained.metadata["test_candidates"], 160)
        self.assertLess(trained.metadata["metrics"]["feedback_model_mae"], trained.metadata["metrics"]["rule_baseline_mae"])
        self.assertGreaterEqual(trained.metadata["training_seconds"], 0)

    def test_ranker_uses_rule_baseline_when_feedback_training_is_not_activated(self):
        entry = {"section_id": "s", "subject_id": "x", "faculty_id": "f", "classroom_id": "r", "day_of_week": 1, "period_number": 1, "period_count": 1}
        with patch.object(quality, "train_feedback_model", return_value=quality.FeedbackTrainingResult(
            None, quality._fallback_training_metadata("insufficient_distinct_reviewed_candidates", 4),
        )):
            _index, metadata = quality.rank_timetable_candidates(
                [[entry]], [{"id": "s"}], [{"day_of_week": 1, "slot_order": 1, "period_number": 1}], client=object(),
            )
        self.assertEqual(metadata["ranking_method"], "rule_based_fallback")
        self.assertEqual(metadata["training_status"], "fallback")
        self.assertEqual(metadata["training_dataset_size"], 4)

    def test_authenticated_generation_endpoint_scopes_its_database_client_to_ranker(self):
        client = object()
        request = TimetableGenerationRequest(
            branch_id=UUID("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"),
            academic_year_id=UUID("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"),
            section_ids=[UUID("cccccccc-cccc-4ccc-8ccc-cccccccccccc")],
        )

        def generate(_client, *_args):
            self.assertIs(quality._FEEDBACK_CLIENT_CONTEXT.get(), client)
            return "generated"

        with patch("app.api.timetable.generate_timetable_preview", side_effect=generate):
            result = generate_preview(request, client)
        self.assertEqual(result, "generated")
        self.assertIsNone(quality._FEEDBACK_CLIENT_CONTEXT.get())


if __name__ == "__main__":
    unittest.main()
