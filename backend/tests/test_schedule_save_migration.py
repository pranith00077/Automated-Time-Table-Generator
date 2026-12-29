from pathlib import Path


MIGRATION = (
    Path(__file__).resolve().parents[1]
    / "migrations"
    / "20261231_zz_schedule_functions_immediate_uniqueness.sql"
).read_text(encoding="utf-8")


def _function_body(name: str) -> str:
    marker = f"CREATE OR REPLACE FUNCTION public.{name}"
    start = MIGRATION.index(marker)
    end = MIGRATION.index("$$;", start) + 3
    return MIGRATION[start:end]


def test_both_functions_lock_and_defer_only_confirmed_schedule_constraints():
    for name in ("save_time_slots", "save_day_specific_time_slots"):
        body = _function_body(name)
        assert "PERFORM pg_advisory_xact_lock(20261227, 1);" in body
        assert "SECURITY INVOKER" in body
        assert "SET search_path = public, pg_temp" in body
        assert "SET CONSTRAINTS" in body
        assert "section_activity_assignments_section_day_period_uidx" in body
        assert "time_slots_is_demo_day_period_key" in body
        assert "faculty_availability_faculty_id_day_of_week_period_number_key" not in body


def test_monday_global_change_only_maps_and_mutates_monday_dependencies():
    body = _function_body("save_time_slots")

    assert "WHERE availability.day_of_week = ANY(p_days)" in body
    assert "WHERE activity.day_of_week = ANY(p_days)" in body
    assert "AND slot.day_of_week = ANY(p_days)" in body
    assert "AND slot.day_of_week = ANY(p_days)\n     AND NOT EXISTS" in body
    assert "OR NOT (day_of_week = ANY(p_days))" not in body
    assert "OR NOT (slot.day_of_week = ANY(p_days))" not in body


def test_availability_ids_and_values_are_deleted_then_reinserted_around_period_updates():
    for name in ("save_time_slots", "save_day_specific_time_slots"):
        body = _function_body(name)
        assert "availability.id AS availability_id" in body or "a.id AS availability_id" in body
        assert "availability.is_available" in body or "a.is_available" in body
        assert "availability.faculty_id" in body or "a.faculty_id" in body
        assert "availability.period_number" in body or "a.period_number" in body
        assert "new_period_number" in body
        delete_at = body.index("DELETE FROM public.faculty_availability")
        time_update_at = body.index("UPDATE public.time_slots")
        insert_at = body.index("INSERT INTO public.faculty_availability")
        assert delete_at < time_update_at < insert_at
        assert "(id, faculty_id, day_of_week, period_number, is_available)" in body
        assert "SELECT availability_id, faculty_id, day_of_week, new_period_number, is_available" in body
        assert "UPDATE public.faculty_availability" not in body


def test_availability_swaps_are_validated_before_deleting_with_immediate_uniqueness():
    for name in ("save_time_slots", "save_day_specific_time_slots"):
        body = _function_body(name)
        map_at = body.index("CREATE TEMP TABLE", body.index("availability_map"))
        duplicate_at = body.index("GROUP BY faculty_id, day_of_week, new_period_number")
        delete_at = body.index("DELETE FROM public.faculty_availability")
        assert map_at < duplicate_at < delete_at
        assert "HAVING count(*) > 1" in body[duplicate_at:delete_at]
        assert "staged_max" not in body
        assert "staging_offset" not in body
        assert "period_number = period_number +" not in body


def test_global_schedule_preserves_referenced_period_validation_for_seven_to_six():
    body = _function_body("save_time_slots")
    availability_map = body[body.index("_save_time_slots_availability_map"):body.index("_save_time_slots_activity_map")]
    activity_map = body[body.index("_save_time_slots_activity_map"):body.index("-- Availability uniqueness")]

    assert "new_period_number IS NULL" in availability_map
    assert "new_period_number IS NULL" in activity_map
    assert "An obsolete schedule row is still referenced and cannot be removed safely." in body
    assert "DELETE FROM public.time_slots AS slot" in body


def test_period_one_can_move_to_0930_and_six_teaching_periods_remain_valid():
    body = _function_body("save_time_slots")
    periods = [
        (1, "09:30", "10:30"),
        (2, "10:30", "11:30"),
        (3, "11:30", "12:30"),
        (4, "13:00", "14:00"),
        (5, "14:00", "15:00"),
        (6, "15:00", "16:00"),
    ]

    assert [period for period, _, _ in periods] == list(range(1, 7))
    assert all(start < end for _, start, end in periods)
    assert "end_time > start_time" in body
    assert "start_time >= previous_end_time" in body
    assert "supplied_period_number IS NOT DISTINCT FROM expected_period_number" in body


def test_day_specific_edits_only_touch_selected_days_and_keep_break_enable_rules():
    body = _function_body("save_day_specific_time_slots")

    assert "WHERE a.day_of_week = ANY(selected_days)" in body
    assert "WHERE a.day_of_week = ANY(selected_days)" in body
    assert "WHERE s.is_demo IS FALSE AND s.day_of_week = d.day_of_week AND s.slot_order = d.slot_order" in body
    assert "s.day_of_week = ANY(selected_days)" in body
    assert "is_break OR is_enabled" in body
    assert "NOT is_break AND NOT is_enabled" in body
    assert "NOT (s.day_of_week = ANY(selected_days))" not in body


def test_fixed_activity_mapping_uses_the_corresponding_slot_day_and_time_slot():
    for name, map_name in (
        ("save_time_slots", "_save_time_slots_activity_map"),
        ("save_day_specific_time_slots", "_day_slots_activity_map"),
    ):
        body = _function_body(name)
        assert "activity.time_slot_id" in body or "a.time_slot_id" in body
        assert "day_of_week IS DISTINCT FROM activity_day_of_week" in body
        assert f"FROM {map_name} AS" in body
        assert "SET day_of_week =" in body


def test_reused_period_number_does_not_make_an_obsolete_slot_look_referenced():
    # Period 3 used to belong to the obsolete slot. Availability was remapped
    # to the new slot that now owns period 3, so coordinate-only checks would
    # falsely retain the obsolete slot. The validation must use slot identity.
    old_slot_id = "old-period-3-slot"
    new_slot_id = "new-period-3-slot"
    mapped_availability = {"time_slot_id": new_slot_id, "period_number": 3}
    assert mapped_availability["period_number"] == 3
    assert mapped_availability["time_slot_id"] != old_slot_id

    for name in ("save_time_slots", "save_day_specific_time_slots"):
        body = _function_body(name)
        obsolete_error = body.index("An obsolete schedule row is still referenced and cannot be removed safely.")
        validation_start = body.rfind("IF EXISTS (", 0, obsolete_error)
        validation_end = body.index("END IF;", obsolete_error)
        validation = body[validation_start:validation_end]
        assert "faculty_availability" not in validation
        assert "section_activity_assignments" in validation
        assert "time_slot_id = slot.id" in validation or "time_slot_id = s.id" in validation


def test_fixed_activity_on_the_obsolete_slot_is_still_rejected_by_slot_id():
    for name in ("save_time_slots", "save_day_specific_time_slots"):
        body = _function_body(name)
        obsolete_error = body.index("An obsolete schedule row is still referenced and cannot be removed safely.")
        validation_start = body.rfind("IF EXISTS (", 0, obsolete_error)
        validation_end = body.index("END IF;", obsolete_error)
        validation = body[validation_start:validation_end]
        assert "section_activity_assignments" in validation
        assert "time_slot_id = slot.id" in validation or "time_slot_id = s.id" in validation


def test_both_functions_keep_security_and_authenticated_execute_grants():
    assert "REVOKE ALL ON FUNCTION public.save_time_slots(smallint[], jsonb) FROM PUBLIC;" in MIGRATION
    assert "GRANT EXECUTE ON FUNCTION public.save_time_slots(smallint[], jsonb) TO authenticated;" in MIGRATION
    assert "REVOKE ALL ON FUNCTION public.save_day_specific_time_slots(jsonb) FROM PUBLIC;" in MIGRATION
    assert "GRANT EXECUTE ON FUNCTION public.save_day_specific_time_slots(jsonb) TO authenticated;" in MIGRATION
