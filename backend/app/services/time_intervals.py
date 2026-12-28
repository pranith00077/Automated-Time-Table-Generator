from typing import Any


def _minutes(value: Any) -> int | None:
    text = str(value or "")[:5]
    try:
        hour, minute = (int(part) for part in text.split(":"))
    except (TypeError, ValueError):
        return None
    return hour * 60 + minute if 0 <= hour < 24 and 0 <= minute < 60 else None


def intervals_overlap(left: dict[str, Any], right: dict[str, Any]) -> bool:
    if int(left.get("day_of_week") or 0) != int(right.get("day_of_week") or 0):
        return False
    left_start, left_end = _minutes(left.get("start_time")), _minutes(left.get("end_time"))
    right_start, right_end = _minutes(right.get("start_time")), _minutes(right.get("end_time"))
    return all(value is not None for value in (left_start, left_end, right_start, right_end)) and left_start < right_end and right_start < left_end


def interval_fits(slot: dict[str, Any], availability: dict[str, Any]) -> bool:
    if int(slot.get("day_of_week") or 0) != int(availability.get("day_of_week") or 0):
        return False
    slot_start, slot_end = _minutes(slot.get("start_time")), _minutes(slot.get("end_time"))
    available_start, available_end = _minutes(availability.get("start_time")), _minutes(availability.get("end_time"))
    return all(value is not None for value in (slot_start, slot_end, available_start, available_end)) and available_start <= slot_start and slot_end <= available_end
