"""Timetable quality features and feedback-trained candidate ranking."""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime, timezone
from hashlib import sha256
import json
import logging
from math import isfinite
from statistics import pstdev
from threading import Lock
from time import monotonic
from typing import Any

from supabase import Client
from contextvars import ContextVar, Token
from contextlib import contextmanager


QUALITY_WEIGHTS = {
    "section_daily_imbalance": 0.18,
    "faculty_daily_imbalance": 0.18,
    "section_gaps": 0.20,
    "faculty_idle_gaps": 0.16,
    "repeated_subject_same_day": 0.14,
    "early_period_use": 0.07,
    "late_period_use": 0.07,
}

logger = logging.getLogger(__name__)
MIN_FEEDBACK_CANDIDATES = 30
MIN_RATING_STDDEV = 0.5
FEEDBACK_CATEGORY_WEIGHT = 0.20
FEEDBACK_MODEL_VERSION = "feedback-rf-v1"

# These values have explicit ordered meanings in the feedback form. "not
# reviewed" and unknown values are ignored. Free-text comments are not queried.
CATEGORY_SIGNALS = {
    "section_distribution": {"balanced": 1.0, "uneven": 0.0},
    "faculty_workload": {"balanced": 1.0, "uneven": 0.0},
    "schedule_gaps": {"few": 1.0, "some": 0.5, "many": 0.0},
    "room_suitability": {"suitable": 1.0, "mixed": 0.5, "unsuitable": 0.0},
}

RATING_AGGREGATION_STRATEGY = (
    "Arithmetic mean of distinct reviewers' 1-5 ratings per candidate; map to 0-100; "
    "blend with the mean of explicitly ordered reviewed category signals at 20%. "
    "Each candidate is one training example. Comments are excluded."
)
FEEDBACK_EVALUATION_POLICY = (
    "Require at least 30 distinct candidates and population standard deviation of candidate mean ratings >= 0.5 stars; "
    "use a deterministic 75/25 candidate-level train/test split and activate only when held-out MAE is strictly below the rule baseline."
)


class TimetableQualityError(ValueError):
    """Candidate data could not be safely converted into quality features."""


def _value(row: Any, name: str, default: Any = None) -> Any:
    if isinstance(row, dict):
        return row.get(name, default)
    return getattr(row, name, default)


def _ratio(value: float, denominator: float) -> float:
    return min(1.0, max(0.0, value / denominator)) if denominator > 0 else 0.0


def _positive_int(value: Any, label: str) -> int:
    if isinstance(value, bool):
        raise TimetableQualityError(f"Candidate {label} must be a positive integer.")
    try:
        parsed = int(value)
    except (TypeError, ValueError, OverflowError):
        raise TimetableQualityError(f"Candidate {label} must be a positive integer.") from None
    if parsed <= 0 or (not isinstance(value, str) and value != parsed):
        raise TimetableQualityError(f"Candidate {label} must be a positive integer.")
    return parsed


def _required_id(value: Any, label: str) -> str:
    if value is None or not str(value).strip():
        raise TimetableQualityError(f"Candidate is missing required {label} data.")
    return str(value)


def _slot_map(teaching_slots: list[Any]) -> tuple[dict[int, list[int]], dict[tuple[int, int], int]]:
    by_day: dict[int, list[tuple[int, int]]] = defaultdict(list)
    seen_slots: set[tuple[int, int]] = set()
    seen_orders: set[tuple[int, int]] = set()
    for slot in teaching_slots:
        day = _positive_int(_value(slot, "day_of_week"), "configured slot day")
        period = _positive_int(_value(slot, "period_number"), "configured slot period")
        raw_order = _value(slot, "slot_order")
        order = _positive_int(raw_order if raw_order is not None else period, "configured slot order")
        slot_key = (day, period)
        order_key = (day, order)
        if slot_key in seen_slots or order_key in seen_orders:
            raise TimetableQualityError("Configured teaching slots contain duplicate day, period, or order values.")
        seen_slots.add(slot_key)
        seen_orders.add(order_key)
        by_day[day].append((order, period))
    if not by_day:
        raise TimetableQualityError("No valid configured teaching slots are available for quality scoring.")
    periods_by_day: dict[int, list[int]] = {}
    index_by_key: dict[tuple[int, int], int] = {}
    for day, slots in by_day.items():
        periods = [period for _, period in sorted(slots)]
        periods_by_day[day] = periods
        for index, period in enumerate(periods):
            index_by_key[(day, period)] = index
    return periods_by_day, index_by_key


def _entry_indices(entry: Any, periods_by_day: dict[int, list[int]], index_by_key: dict[tuple[int, int], int]) -> tuple[int, list[int]]:
    day = _positive_int(_value(entry, "day_of_week"), "placement day")
    start_period = _positive_int(_value(entry, "period_number"), "placement period")
    duration = _positive_int(_value(entry, "period_count"), "placement period count")
    start = index_by_key.get((day, start_period))
    if start is None:
        raise TimetableQualityError("Candidate placement does not map to a configured teaching slot.")
    indices = list(range(start, min(start + duration, len(periods_by_day.get(day, [])))))
    if len(indices) != duration:
        raise TimetableQualityError("Candidate session is truncated by the configured teaching slots.")
    return day, indices


def extract_quality_features(
    entries: list[Any], sections: list[dict[str, Any]], teaching_slots: list[Any],
) -> dict[str, float]:
    """Extract normalized 0..1 soft-quality penalties from a valid candidate."""
    if not sections:
        raise TimetableQualityError("Candidate has no configured sections.")
    periods_by_day, index_by_key = _slot_map(teaching_slots)
    days = sorted(periods_by_day)
    section_ids = [
        _required_id(_value(section, "id", _value(section, "section_id")), "section identifier")
        for section in sections
    ]
    if len(set(section_ids)) != len(section_ids):
        raise TimetableQualityError("Configured sections contain duplicate identifiers.")
    section_daily: dict[str, dict[int, int]] = {section_id: {day: 0 for day in days} for section_id in section_ids}
    faculty_daily: dict[str, dict[int, int]] = defaultdict(lambda: {day: 0 for day in days})
    section_occupied: dict[tuple[str, int], set[int]] = defaultdict(set)
    faculty_occupied: dict[tuple[str, int], set[int]] = defaultdict(set)
    subject_daily_sessions: dict[tuple[str, str, int], int] = defaultdict(int)
    total_entries = 0
    early_uses = 0
    late_uses = 0

    for entry in entries:
        section_id = _required_id(_value(entry, "section_id"), "section identifier")
        if section_id not in section_daily:
            raise TimetableQualityError("Candidate entry references a section outside the selected sections.")
        subject_id = _value(entry, "subject_id")
        faculty_id = _value(entry, "faculty_id")
        classroom_id = _value(entry, "classroom_id")
        assignment_id = _value(entry, "section_activity_assignment_id")
        activity_type = str(_value(entry, "activity_type", "normal") or "normal").lower()
        day, indices = _entry_indices(entry, periods_by_day, index_by_key)
        if assignment_id is not None:
            _required_id(assignment_id, "fixed activity assignment identifier")
            if activity_type not in {"library", "no_class", "seminar"}:
                raise TimetableQualityError("Fixed activity has an invalid activity type.")
            if subject_id is not None or faculty_id is not None or classroom_id is not None or len(indices) != 1:
                raise TimetableQualityError("Fixed activity contains invalid subject, faculty, room, or duration data.")
        else:
            if activity_type != "normal":
                raise TimetableQualityError("Movable candidate entry has an invalid activity type.")
            _required_id(subject_id, "subject identifier")
            _required_id(faculty_id, "faculty identifier")
            _required_id(classroom_id, "classroom identifier")
        total_entries += 1
        for index in indices:
            section_occupied[(section_id, day)].add(index)
            section_daily[section_id][day] += 1
            if faculty_id:
                faculty_key = str(faculty_id)
                faculty_occupied[(faculty_key, day)].add(index)
                faculty_daily[faculty_key][day] += 1
        if subject_id:
            subject_daily_sessions[(section_id, str(subject_id), day)] += 1
        if indices[0] == 0:
            early_uses += 1
        if indices[-1] == len(periods_by_day[day]) - 1:
            late_uses += 1

    def imbalance(rows: list[dict[int, int]]) -> float:
        values = []
        for daily in rows:
            counts = [daily.get(day, 0) for day in days]
            if counts:
                mean = sum(counts) / len(counts)
                capacity = max((len(periods_by_day[day]) for day in days), default=0)
                values.append(_ratio(sum(abs(count - mean) for count in counts) / len(counts), capacity))
        return sum(values) / len(values) if values else 0.0

    def gap_ratio(occupied: dict[tuple[str, int], set[int]]) -> float:
        gaps = 0
        possible = 0
        for (_, day), indices in occupied.items():
            if len(indices) > 1:
                gaps += max(indices) - min(indices) + 1 - len(indices)
                possible += max(0, len(periods_by_day.get(day, [])) - 2)
        return _ratio(gaps, possible)

    repeated = sum(max(0, count - 1) for count in subject_daily_sessions.values())
    subject_sessions = sum(subject_daily_sessions.values())
    return {
        "section_daily_imbalance": imbalance(list(section_daily.values())),
        "faculty_daily_imbalance": imbalance(list(faculty_daily.values())),
        "section_gaps": gap_ratio(section_occupied),
        "faculty_idle_gaps": gap_ratio(faculty_occupied),
        "repeated_subject_same_day": _ratio(repeated, subject_sessions),
        "early_period_use": _ratio(early_uses, total_entries),
        "late_period_use": _ratio(late_uses, total_entries),
    }


def rule_based_score(features: dict[str, float]) -> tuple[float, dict[str, float]]:
    penalties = {
        name: QUALITY_WEIGHTS[name] * min(1.0, max(0.0, float(features.get(name, 0.0)))) * 100.0
        for name in QUALITY_WEIGHTS
    }
    score = min(100.0, max(0.0, 100.0 - sum(penalties.values())))
    return score, penalties


@dataclass
class FeedbackTrainingResult:
    model: Any | None
    metadata: dict[str, Any]


_FEEDBACK_MODEL_CACHE: dict[str, FeedbackTrainingResult] = {}
_FEEDBACK_MODEL_LOCK = Lock()
_FEEDBACK_CLIENT_CONTEXT: ContextVar[Client | None] = ContextVar("feedback_training_client", default=None)


def dashboard_feedback_model_status(latest_feedback_at: str | None = None) -> dict[str, Any]:
    """Describe the latest evaluated process-local model without training here."""
    with _FEEDBACK_MODEL_LOCK:
        results = list(_FEEDBACK_MODEL_CACHE.values())
    latest = max(
        results,
        key=lambda result: str(result.metadata.get("evaluated_at") or ""),
        default=None,
    )
    if latest is None:
        return {
            "active": False,
            "status": "rule_based_fallback",
            "label": "Rule-based ranking",
            "minimum_candidates": MIN_FEEDBACK_CANDIDATES,
            "training_candidates": 0,
            "reason": "Feedback model has not been evaluated by this backend process yet.",
            "evaluated_at": None,
        }

    metadata = latest.metadata
    evaluated_at = metadata.get("evaluated_at")
    stale = False
    try:
        if latest_feedback_at and evaluated_at:
            latest_feedback = datetime.fromisoformat(latest_feedback_at.replace("Z", "+00:00"))
            evaluated = datetime.fromisoformat(str(evaluated_at).replace("Z", "+00:00"))
            stale = latest_feedback > evaluated
    except (TypeError, ValueError):
        stale = True

    active = latest.model is not None and not stale
    return {
        "active": active,
        "status": "feedback_trained" if active else "rule_based_fallback",
        "label": "Feedback-trained Random Forest" if active else "Rule-based ranking",
        "minimum_candidates": MIN_FEEDBACK_CANDIDATES,
        "training_candidates": int(metadata.get("training_candidates") or 0),
        "reason": "A newer feedback submission requires evaluation during the next generation." if stale else str(metadata.get("reason") or ""),
        "evaluated_at": evaluated_at,
    }


@contextmanager
def feedback_training_client(client: Client):
    """Scope authenticated RLS access to synchronous preview generation."""
    token: Token[Client | None] = _FEEDBACK_CLIENT_CONTEXT.set(client)
    try:
        yield
    finally:
        _FEEDBACK_CLIENT_CONTEXT.reset(token)


def _fallback_training_metadata(reason: str, dataset_size: int = 0, training_seconds: float = 0.0) -> dict[str, Any]:
    return {
        "status": "fallback",
        "model_version": None,
        "dataset_size": dataset_size,
        "training_candidates": 0,
        "test_candidates": 0,
        "rating_stddev": None,
        "metrics": {},
        "training_seconds": round(training_seconds, 6),
        "reason": reason,
        "aggregation_strategy": RATING_AGGREGATION_STRATEGY,
        "evaluation_policy": FEEDBACK_EVALUATION_POLICY,
    }


def _record_training_result(result: FeedbackTrainingResult) -> FeedbackTrainingResult:
    """Emit metadata to backend logs without logging reviewer content or identity."""
    logger.info("Feedback model training metadata: %s", json.dumps(result.metadata, sort_keys=True))
    return result


def _fetch_feedback_rows(client: Client) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    offset = 0
    page_size = 1000
    while True:
        page = (
            client.table("timetable_candidate_feedback")
            .select("generation_group_id, candidate_signature, reviewer_auth_user_id, rating, categories")
            .order("submitted_at")
            .range(offset, offset + page_size - 1)
            .execute()
            .data
            or []
        )
        rows.extend(page)
        if len(page) < page_size:
            return rows
        offset += page_size


def _category_signal(categories: Any) -> float | None:
    if not isinstance(categories, dict):
        return None
    values = []
    for category, allowed_values in CATEGORY_SIGNALS.items():
        value = categories.get(category)
        if isinstance(value, str) and value in allowed_values:
            values.append(allowed_values[value])
    return sum(values) / len(values) if values else None


def _valid_feature_snapshot(value: Any) -> dict[str, float] | None:
    if not isinstance(value, dict) or set(value) != set(QUALITY_WEIGHTS):
        return None
    features: dict[str, float] = {}
    for name in QUALITY_WEIGHTS:
        raw = value.get(name)
        if isinstance(raw, bool):
            return None
        try:
            number = float(raw)
        except (TypeError, ValueError, OverflowError):
            return None
        if not isfinite(number) or not 0.0 <= number <= 1.0:
            return None
        features[name] = number
    return features


def _feedback_training_examples(client: Client) -> tuple[list[dict[str, Any]], int]:
    """Build one training row per candidate from immutable registered snapshots."""
    feedback_rows = _fetch_feedback_rows(client)
    candidate_keys = list({
        (str(row.get("generation_group_id") or ""), str(row.get("candidate_signature") or ""))
        for row in feedback_rows
        if row.get("generation_group_id") and row.get("candidate_signature")
    })
    registered: dict[tuple[str, str], dict[str, float]] = {}
    group_ids = list({key[0] for key in candidate_keys})
    for start in range(0, len(group_ids), 100):
        rows = (
            client.table("timetable_generation_candidates")
            .select("generation_group_id, candidate_signature, feature_snapshot")
            .in_("generation_group_id", group_ids[start:start + 100])
            .execute()
            .data
            or []
        )
        for row in rows:
            key = (str(row.get("generation_group_id") or ""), str(row.get("candidate_signature") or ""))
            features = _valid_feature_snapshot(row.get("feature_snapshot"))
            if key in candidate_keys and features is not None:
                registered[key] = features

    reviewers_by_candidate: dict[tuple[str, str], set[str]] = defaultdict(set)
    collected: dict[tuple[str, str], dict[str, Any]] = {}
    invalid_records = 0
    for row in feedback_rows:
        key = (str(row.get("generation_group_id") or ""), str(row.get("candidate_signature") or ""))
        if key not in registered:
            invalid_records += 1
            continue
        reviewer_id = str(row.get("reviewer_auth_user_id") or "")
        rating = row.get("rating")
        if not reviewer_id or isinstance(rating, bool) or not isinstance(rating, int) or not 1 <= rating <= 5:
            invalid_records += 1
            continue
        if reviewer_id in reviewers_by_candidate[key]:
            # Database uniqueness should prevent this; defend against malformed imports.
            invalid_records += 1
            continue
        reviewers_by_candidate[key].add(reviewer_id)
        bucket = collected.setdefault(key, {"ratings": [], "category_signals": []})
        bucket["ratings"].append(rating)
        category_signal = _category_signal(row.get("categories"))
        if category_signal is not None:
            bucket["category_signals"].append(category_signal)

    examples = []
    for key, values in collected.items():
        ratings = values["ratings"]
        if not ratings:
            continue
        mean_rating = sum(ratings) / len(ratings)
        rating_target = (mean_rating - 1.0) * 25.0
        category_signals = values["category_signals"]
        category_target = sum(category_signals) / len(category_signals) * 100.0 if category_signals else None
        target = rating_target if category_target is None else (
            (1.0 - FEEDBACK_CATEGORY_WEIGHT) * rating_target
            + FEEDBACK_CATEGORY_WEIGHT * category_target
        )
        examples.append({
            "key": key,
            "features": registered[key],
            "target": target,
            "mean_rating": mean_rating,
            "reviewer_count": len(ratings),
        })
    return examples, invalid_records


def train_feedback_model(client: Client) -> FeedbackTrainingResult:
    """Train/evaluate from RLS-visible feedback, or return a documented fallback."""
    started = monotonic()
    try:
        examples, invalid_records = _feedback_training_examples(client)
    except Exception as error:
        logger.warning("Feedback model dataset load failed (%s).", error.__class__.__name__)
        return _record_training_result(FeedbackTrainingResult(None, _fallback_training_metadata("feedback_dataset_unavailable", training_seconds=monotonic() - started)))

    dataset_size = len(examples)
    ratings = [example["mean_rating"] for example in examples]
    rating_stddev = pstdev(ratings) if len(ratings) > 1 else 0.0
    base_metadata = _fallback_training_metadata("insufficient_distinct_reviewed_candidates", dataset_size, monotonic() - started)
    base_metadata.update({"rating_stddev": round(rating_stddev, 6), "invalid_records": invalid_records})
    if dataset_size < MIN_FEEDBACK_CANDIDATES:
        return _record_training_result(FeedbackTrainingResult(None, base_metadata))
    if len({round(rating, 8) for rating in ratings}) < 2 or rating_stddev < MIN_RATING_STDDEV:
        base_metadata["reason"] = "insufficient_rating_variation"
        return _record_training_result(FeedbackTrainingResult(None, base_metadata))

    dataset_fingerprint = sha256(json.dumps(
        [(example["key"], example["features"], round(example["target"], 8)) for example in sorted(examples, key=lambda item: item["key"])],
        sort_keys=True, separators=(",", ":"),
    ).encode("utf-8")).hexdigest()
    with _FEEDBACK_MODEL_LOCK:
        cached = _FEEDBACK_MODEL_CACHE.get(dataset_fingerprint)
        if cached is not None:
            return cached
        try:
            import numpy as np
            from sklearn.ensemble import RandomForestRegressor
            from sklearn.metrics import mean_absolute_error, mean_squared_error, r2_score
            from sklearn.model_selection import train_test_split

            feature_names = list(QUALITY_WEIGHTS)
            matrix = np.array([[example["features"][name] for name in feature_names] for example in examples], dtype=float)
            targets = np.array([example["target"] for example in examples], dtype=float)
            indexes = np.arange(dataset_size)
            train_indexes, test_indexes = train_test_split(indexes, test_size=0.25, random_state=20261230)
            model = RandomForestRegressor(
                n_estimators=128,
                max_depth=8,
                min_samples_leaf=2,
                random_state=20261230,
                n_jobs=1,
            )
            model.fit(matrix[train_indexes], targets[train_indexes])
            predictions = model.predict(matrix[test_indexes])
            baseline_predictions = np.array([
                rule_based_score(examples[int(index)]["features"])[0]
                for index in test_indexes
            ], dtype=float)
            test_targets = targets[test_indexes]
            model_mae = float(mean_absolute_error(test_targets, predictions))
            baseline_mae = float(mean_absolute_error(test_targets, baseline_predictions))
            model_rmse = float(mean_squared_error(test_targets, predictions) ** 0.5)
            baseline_rmse = float(mean_squared_error(test_targets, baseline_predictions) ** 0.5)
            r2 = float(r2_score(test_targets, predictions)) if len(test_targets) > 1 else 0.0
            metrics = {
                "feedback_model_mae": model_mae,
                "rule_baseline_mae": baseline_mae,
                "feedback_model_rmse": model_rmse,
                "rule_baseline_rmse": baseline_rmse,
                "feedback_model_r2": r2,
            }
            elapsed = monotonic() - started
            passed = (
                all(isfinite(value) for value in metrics.values())
                and model_mae < baseline_mae
                and baseline_mae - model_mae > 1e-9
            )
            metadata = {
                "status": "activated" if passed else "fallback",
                "model_version": f"{FEEDBACK_MODEL_VERSION}-{dataset_fingerprint[:12]}" if passed else None,
                "dataset_size": dataset_size,
                "training_candidates": int(len(train_indexes)),
                "test_candidates": int(len(test_indexes)),
                "rating_stddev": round(rating_stddev, 6),
                "metrics": {name: round(value, 6) for name, value in metrics.items()},
                "training_seconds": round(elapsed, 6),
                "reason": "evaluation_passed" if passed else "feedback_model_did_not_beat_rule_baseline",
                "invalid_records": invalid_records,
                "aggregation_strategy": RATING_AGGREGATION_STRATEGY,
                "evaluation_policy": FEEDBACK_EVALUATION_POLICY,
                "evaluated_at": datetime.now(timezone.utc).isoformat(),
            }
            result = FeedbackTrainingResult(model if passed else None, metadata)
            _FEEDBACK_MODEL_CACHE[dataset_fingerprint] = result
            return _record_training_result(result)
        except Exception as error:
            elapsed = monotonic() - started
            logger.warning("Feedback model training/evaluation failed (%s).", error.__class__.__name__)
            metadata = _fallback_training_metadata("model_training_or_evaluation_failed", dataset_size, elapsed)
            metadata.update({"rating_stddev": round(rating_stddev, 6), "invalid_records": invalid_records})
            result = FeedbackTrainingResult(None, metadata)
            _FEEDBACK_MODEL_CACHE[dataset_fingerprint] = result
            return _record_training_result(result)


def rank_timetable_candidates(
    candidates: list[list[Any]],
    sections: list[dict[str, Any]],
    teaching_slots: list[Any],
    deadline: float | None = None,
    client: Client | None = None,
) -> tuple[int, dict[str, Any]]:
    """Rank already independently validated candidates; return index and metadata."""
    if not candidates:
        raise TimetableQualityError("No validated candidates were available for quality ranking.")
    names = list(QUALITY_WEIGHTS)
    evaluated: list[tuple[int, dict[str, float], tuple[float, dict[str, float]]]] = []
    for index, entries in enumerate(candidates):
        if deadline is not None and monotonic() >= deadline and evaluated:
            break
        try:
            features = extract_quality_features(entries, sections, teaching_slots)
            if set(features) != set(names) or any(
                not isfinite(float(features[name])) or not 0.0 <= float(features[name]) <= 1.0
                for name in names
            ):
                raise ValueError("Quality features were incomplete or outside the normalized range.")
            rule_result = rule_based_score(features)
            if not isfinite(rule_result[0]):
                raise ValueError("Quality score was not finite.")
            evaluated.append((index, features, rule_result))
        except Exception:
            # Malformed candidate data is rejected instead of assigned a fabricated score.
            if deadline is not None and monotonic() >= deadline:
                break
            continue
        if deadline is not None and monotonic() >= deadline:
            break
    if not evaluated:
        raise TimetableQualityError("No candidate could be safely scored from its timetable data.")

    ranking_method = "rule_based_fallback"
    scores = [result[2][0] for result in evaluated]
    client = client or _FEEDBACK_CLIENT_CONTEXT.get()
    training_result = train_feedback_model(client) if client is not None and (deadline is None or monotonic() < deadline) else FeedbackTrainingResult(
        None,
        _fallback_training_metadata("authenticated_feedback_database_client_unavailable"),
    )
    model = training_result.model
    if model is not None and (deadline is None or monotonic() < deadline):
        try:
            import numpy as np

            predictions = model.predict(np.array([[row[1][name] for name in names] for row in evaluated]))
            if deadline is None or monotonic() < deadline:
                prediction_scores = [float(score) for score in predictions]
                if len(prediction_scores) != len(evaluated) or any(not isfinite(score) for score in prediction_scores):
                    raise ValueError("Model returned invalid timetable quality predictions.")
                scores = [min(100.0, max(0.0, score)) for score in prediction_scores]
                ranking_method = "random_forest_genuine_feedback"
        except Exception:
            ranking_method = "rule_based_feedback_model_prediction_failed"
            training_result = FeedbackTrainingResult(None, {**training_result.metadata, "status": "fallback", "reason": "model_prediction_failed"})
    elif model is not None:
        ranking_method = "rule_based_training_exceeded_generation_deadline"
        training_result = FeedbackTrainingResult(None, {
            **training_result.metadata,
            "status": "fallback",
            "reason": "training_exceeded_generation_deadline",
        })
    best_evaluated_index = max(
        range(len(evaluated)),
        key=lambda position: (scores[position], evaluated[position][2][0], -evaluated[position][0]),
    )
    best_index, features, (rule_score, penalties) = evaluated[best_evaluated_index]
    metadata = {
        "score": int(round(scores[best_evaluated_index])),
        "ranking_method": ranking_method,
        "validated_candidate_count": len(evaluated),
        "feature_values": features,
        "penalty_points": penalties,
        "rule_score": int(round(rule_score)),
        "training_note": training_result.metadata["reason"],
        "model_version": training_result.metadata["model_version"],
        "training_status": training_result.metadata["status"],
        "training_dataset_size": training_result.metadata["dataset_size"],
        "training_candidates": training_result.metadata["training_candidates"],
        "test_candidates": training_result.metadata["test_candidates"],
        "training_metrics": training_result.metadata["metrics"],
        "training_seconds": training_result.metadata["training_seconds"],
        "training_metadata": training_result.metadata,
    }
    return best_index, metadata
