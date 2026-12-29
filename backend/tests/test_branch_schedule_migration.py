from pathlib import Path


MIGRATION = (Path(__file__).parents[1] / "migrations" / "20270101_branch_specific_time_slots.sql").read_text(encoding="utf-8")


def test_branch_schedule_migration_copies_existing_rows_and_remaps_activities_without_deleting_source():
    assert "ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES public.branches(id) ON DELETE CASCADE" in MIGRATION
    assert "CASE" in MIGRATION and "THEN 6" in MIGRATION and "THEN 7" in MIGRATION
    assert "INSERT INTO public.time_slots" in MIGRATION
    assert "SET time_slot_id = copied.new_id" in MIGRATION
    data_copy_section = MIGRATION[:MIGRATION.index("CREATE OR REPLACE FUNCTION public.save_day_specific_time_slots")]
    assert "DELETE FROM public.time_slots" not in data_copy_section
    assert "ON COMMIT DROP" in MIGRATION
    assert "count(*) FILTER (WHERE is_break IS FALSE) <> 7" in MIGRATION
    assert "count(DISTINCT period_number) FILTER (WHERE is_break IS FALSE) <> 7" in MIGRATION
    assert "is_break IS TRUE AND period_number IS NOT NULL" in MIGRATION
    assert "ELSE max(source.slot_order) FILTER" in MIGRATION
    assert "coalesce(" not in MIGRATION[MIGRATION.index("WITH branch_limits"):MIGRATION.index("INSERT INTO public.time_slots")]
    assert "A branch schedule cutoff did not produce its exact sequential teaching-period range." in MIGRATION


def test_branch_schedule_constraints_and_save_functions_are_branch_scoped():
    assert "UNIQUE (branch_id, is_demo, day_of_week, period_number) DEFERRABLE INITIALLY IMMEDIATE" in MIGRATION
    assert "ON public.time_slots (branch_id, is_demo, day_of_week, slot_order)" in MIGRATION
    assert "ON public.time_slots (is_demo, day_of_week, period_number)\n  WHERE branch_id IS NULL" in MIGRATION
    assert "ON public.time_slots (is_demo, day_of_week, slot_order)\n  WHERE branch_id IS NULL" in MIGRATION
    assert "save_day_specific_time_slots(p_branch_id uuid, p_day_periods jsonb)" in MIGRATION
    assert "save_time_slots(p_branch_id uuid, p_days smallint[], p_periods jsonb)" in MIGRATION
    assert "slot.branch_id = p_branch_id" in MIGRATION
    assert "SECURITY INVOKER" in MIGRATION
    assert "PERFORM pg_advisory_xact_lock(20261227, 1)" in MIGRATION
    assert MIGRATION.index("DROP CONSTRAINT IF EXISTS time_slots_is_demo_day_period_key") < MIGRATION.index("INSERT INTO public.time_slots")
    assert "count(*) FILTER (WHERE is_break IS FALSE) <> required_period_count" in MIGRATION


def test_schedule_save_does_not_remap_or_delete_faculty_availability():
    function_sql = MIGRATION[MIGRATION.index("CREATE OR REPLACE FUNCTION public.save_day_specific_time_slots"):]
    assert "faculty_availability" not in function_sql


def test_branch_scoped_save_permissions_revoke_public_and_anon_and_grant_authenticated():
    assert "REVOKE ALL ON FUNCTION public.save_day_specific_time_slots(uuid, jsonb) FROM PUBLIC" in MIGRATION
    assert "REVOKE ALL ON FUNCTION public.save_day_specific_time_slots(uuid, jsonb) FROM anon" in MIGRATION
    assert "GRANT EXECUTE ON FUNCTION public.save_day_specific_time_slots(uuid, jsonb) TO authenticated" in MIGRATION
    assert "REVOKE ALL ON FUNCTION public.save_time_slots(uuid, smallint[], jsonb) FROM anon" in MIGRATION
    assert "GRANT EXECUTE ON FUNCTION public.save_time_slots(uuid, smallint[], jsonb) TO authenticated" in MIGRATION
