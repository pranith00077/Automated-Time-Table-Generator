from pathlib import Path


MIGRATION = Path(__file__).parents[1] / "migrations" / "20270106_custom_section_activities.sql"


def test_custom_activity_rpc_checks_name_range_boundaries_and_enabled_teaching_slots():
    sql = MIGRATION.read_text(encoding="utf-8").lower()

    assert "length(v_name) not between 1 and 80" in sql
    assert "p_start_time >= p_end_time" in sql
    assert "slot.branch_id = p_branch_id" in sql
    assert "slot.start_time = p_start_time" in sql
    assert "slot.end_time = p_end_time" in sql
    assert "slot.is_break is false" in sql
    assert "slot.is_demo is false" in sql
    assert "slot.is_enabled is true" in sql
    assert "the custom activity range must align with complete configured teaching classes" in sql


def test_custom_activity_rpc_keeps_section_conflict_and_admin_authorization_checks():
    sql = MIGRATION.read_text(encoding="utf-8").lower()

    assert "admin.user_id = auth.uid()" in sql
    assert "existing.section_id = p_section_id" in sql
    assert "existing.time_slot_id = any(v_slot_ids)" in sql
    assert "overlaps another fixed activity in this section" in sql


def test_activity_type_constraint_preserves_library_no_class_and_legacy_seminar_values():
    history = (MIGRATION.parents[0] / "20261226_create_section_activity_assignments_table.sql").read_text(encoding="utf-8").lower()
    sql = MIGRATION.read_text(encoding="utf-8").lower()

    assert "check (activity_type in ('library', 'no_class'))" in history
    assert "activity_type in ('library', 'no_class', 'seminar')" in sql
    assert "drop constraint if exists section_activity_assignments_activity_type_check" in sql
    assert "section_activity_assignments_day_check" not in sql.split("drop constraint if exists", 1)[1].split(";")[0]
    assert "section_activity_assignments_period_check" not in sql.split("drop constraint if exists", 1)[1].split(";")[0]
    assert "section_activity_assignments_section_slot_key" not in sql.split("drop constraint if exists", 1)[1].split(";")[0]


def test_edit_replaces_all_rows_for_the_custom_group_inside_the_rpc_transaction():
    sql = MIGRATION.read_text(encoding="utf-8").lower()
    delete_at = sql.index("delete from public.section_activity_assignments as existing")
    insert_at = sql.index("insert into public.section_activity_assignments (", delete_at)
    replacement = sql[delete_at:insert_at]

    assert "where existing.custom_activity_id = p_custom_activity_id" in replacement
    assert "and existing.section_id = p_section_id" in replacement
    assert "existing.activity_type = 'seminar'" not in replacement
    assert sql.index("begin;") < delete_at < insert_at < sql.index("commit;", insert_at)


def test_rpc_rejects_ranges_that_span_disabled_teaching_slots():
    sql = MIGRATION.read_text(encoding="utf-8").lower()

    assert "slot.is_break is false and slot.is_enabled is false" in sql
    assert "slot.start_time < p_end_time and slot.end_time > p_start_time" in sql
    assert "custom activity ranges cannot span disabled teaching classes" in sql


def test_custom_delete_rpc_checks_admin_scope_then_deletes_every_group_row():
    sql = MIGRATION.read_text(encoding="utf-8").lower()
    delete_rpc = sql.split("create or replace function public.delete_custom_section_activity", 1)[1]

    assert "admin.user_id = auth.uid()" in delete_rpc
    assert "existing.section_id = p_section_id" in delete_rpc
    assert "existing.section_id <> p_section_id" in delete_rpc
    assert "delete from public.section_activity_assignments as existing" in delete_rpc
    assert "where existing.custom_activity_id = p_custom_activity_id" in delete_rpc
    assert "get diagnostics v_deleted = row_count" in delete_rpc
