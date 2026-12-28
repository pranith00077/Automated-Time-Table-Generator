"""Transparent timetable quality features and a synthetic-label ML ranker.

The RandomForestRegressor is trained against the documented rule score below.
It learns those defined criteria only; there is no historical timetable-quality
dataset and it does not represent actual student or faculty preferences.
"""

from __future__ import annotations

from collections import defaultdict
from math import isfinite
from time import monotonic
from typing import Any


QUALITY_WEIGHTS = {
    "section_daily_imbalance": 0.18,
    "faculty_daily_imbalance": 0.18,
    "section_gaps": 0.20,
    "faculty_idle_gaps": 0.16,
    "repeated_subject_same_day": 0.14,
    "early_period_use": 0.07,
    "late_period_use": 0.07,
}

SYNTHETIC_LABEL_NOTE = (
    "RandomForestRegressor trained on synthetic labels from the documented rule weights; "
    "the model learns these criteria, not real student or faculty preferences."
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


_MODEL: Any = None
_MODEL_ATTEMPTED = False


def _get_model() -> Any:
    global _MODEL, _MODEL_ATTEMPTED
    if _MODEL_ATTEMPTED:
        return _MODEL
    _MODEL_ATTEMPTED = True
    try:
        import numpy as np
        from sklearn.ensemble import RandomForestRegressor

        rng = np.random.default_rng(20261228)
        names = list(QUALITY_WEIGHTS)
        synthetic_features = rng.uniform(0.0, 1.0, size=(768, len(names)))
        synthetic_labels = np.array([
            rule_based_score(dict(zip(names, row)))[0]
            for row in synthetic_features
        ])
        _MODEL = RandomForestRegressor(
            n_estimators=32, max_depth=8, min_samples_leaf=2,
            random_state=20261228, n_jobs=1,
        ).fit(synthetic_features, synthetic_labels)
    except Exception:
        _MODEL = None
    return _MODEL


def rank_timetable_candidates(
    candidates: list[list[Any]],
    sections: list[dict[str, Any]],
    teaching_slots: list[Any],
    deadline: float | None = None,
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
    if deadline is None or monotonic() < deadline:
        model = _get_model()
    else:
        model = None
    # Training and prediction are synchronous and cannot be interrupted in flight.
    # A checkpoint after each stage keeps an over-budget ML result out of ranking.
    if model is not None and (deadline is None or monotonic() < deadline):
        try:
            import numpy as np

            predictions = model.predict(np.array([[row[1][name] for name in names] for row in evaluated]))
            if deadline is None or monotonic() < deadline:
                prediction_scores = [float(score) for score in predictions]
                if len(prediction_scores) != len(evaluated) or any(not isfinite(score) for score in prediction_scores):
                    raise ValueError("Model returned invalid timetable quality predictions.")
                scores = [min(100.0, max(0.0, score)) for score in prediction_scores]
                ranking_method = "random_forest_synthetic_criteria"
        except Exception:
            ranking_method = "rule_based_fallback"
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
        "training_note": SYNTHETIC_LABEL_NOTE,
    }
    return best_index, metadata
