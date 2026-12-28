-- Update a saved timetable in place. This migration does not create runs,
-- alter table policies, or change existing foreign keys.
BEGIN;

DO $$
DECLARE
  owner_bypasses_rls boolean;
BEGIN
  IF to_regclass('public.timetable_runs') IS NULL
     OR to_regclass('public.timetable_entries') IS NULL THEN
    RAISE EXCEPTION 'The saved timetable tables must exist before installing update_saved_timetable_run.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'timetable_runs'
       AND column_name = 'section_ids_snapshot' AND data_type = 'ARRAY'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'timetable_runs'
       AND column_name = 'section_snapshots' AND data_type = 'jsonb'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'timetable_runs'
       AND column_name = 'input_fingerprint' AND data_type = 'text'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'timetable_runs'
       AND column_name = 'teaching_slots_snapshot' AND data_type = 'jsonb'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'timetable_runs'
       AND column_name = 'break_slots_snapshot' AND data_type = 'jsonb'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'timetable_runs'
       AND column_name = 'save_request_id' AND data_type = 'uuid'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'timetable_entries'
       AND column_name = 'entry_snapshot' AND data_type = 'jsonb'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'timetable_entries'
       AND column_name = 'subject_id' AND data_type = 'uuid' AND is_nullable = 'YES'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'timetable_entries'
       AND column_name = 'faculty_id' AND data_type = 'uuid' AND is_nullable = 'YES'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'timetable_entries'
       AND column_name = 'classroom_id' AND data_type = 'uuid' AND is_nullable = 'YES'
  ) THEN
    RAISE EXCEPTION 'Unexpected saved timetable schema. Apply and verify the saved timetable snapshot migration first.';
  END IF;

  SELECT role.rolbypassrls INTO owner_bypasses_rls
    FROM pg_roles AS role WHERE role.rolname = current_user;
  IF EXISTS (
    SELECT 1 FROM pg_class AS rel
     WHERE rel.oid IN ('public.timetable_runs'::regclass, 'public.timetable_entries'::regclass)
       AND rel.relforcerowsecurity
  ) AND NOT coalesce(owner_bypasses_rls, false) THEN
    RAISE EXCEPTION 'Cannot install the update RPC: a saved timetable table forces RLS and its function owner cannot bypass RLS.';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.update_saved_timetable_run(p_run_id uuid, payload jsonb)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  saved_run public.timetable_runs%ROWTYPE;
  entry_json jsonb;
  submitted_section_ids uuid[];
  expected_entry_count integer;
  inserted_entry_count integer := 0;
  old_fixed_count integer;
  new_fixed_count integer;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.admin_users AS admin WHERE admin.user_id = auth.uid()
  ) THEN
    RAISE EXCEPTION 'Administrator access is required to update a saved timetable.' USING ERRCODE = '42501';
  END IF;

  SELECT run.* INTO saved_run
    FROM public.timetable_runs AS run
   WHERE run.id = p_run_id
   FOR UPDATE;
  IF NOT FOUND OR saved_run.save_request_id IS NULL THEN
    RAISE EXCEPTION 'Saved timetable % was not found or is not editable.', p_run_id USING ERRCODE = 'P0002';
  END IF;

  IF jsonb_typeof(payload) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'The edited timetable payload is incomplete or invalid.' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(payload->'section_ids') IS DISTINCT FROM 'array'
     OR jsonb_typeof(payload->'section_snapshots') IS DISTINCT FROM 'array'
     OR jsonb_typeof(payload->'entries') IS DISTINCT FROM 'array'
     OR jsonb_typeof(payload->'teaching_slots') IS DISTINCT FROM 'array'
     OR jsonb_typeof(payload->'break_slots') IS DISTINCT FROM 'array'
     OR coalesce(payload->>'input_fingerprint', '') !~ '^[0-9a-fA-F]{64}$' THEN
    RAISE EXCEPTION 'The edited timetable payload is missing required arrays or its input fingerprint.' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(payload->'entries') = 0 THEN
    RAISE EXCEPTION 'At least one timetable entry is required.' USING ERRCODE = '22023';
  END IF;

  SELECT array_agg(item.value::uuid ORDER BY item.value::uuid)
    INTO submitted_section_ids
    FROM jsonb_array_elements_text(payload->'section_ids') AS item(value);
  IF submitted_section_ids IS NULL OR submitted_section_ids IS DISTINCT FROM saved_run.section_ids_snapshot THEN
    RAISE EXCEPTION 'An update cannot change the saved timetable section scope.' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(payload->'section_snapshots') <> cardinality(saved_run.section_ids_snapshot)
     OR (SELECT count(DISTINCT NULLIF(item.section_snapshot->>'section_id', '')::uuid)
           FROM jsonb_array_elements(payload->'section_snapshots') AS item(section_snapshot)) <> cardinality(saved_run.section_ids_snapshot)
     OR EXISTS (
       SELECT 1
         FROM jsonb_array_elements(payload->'section_snapshots') AS item(section_snapshot)
        WHERE NULLIF(item.section_snapshot->>'section_id', '')::uuid IS NULL
           OR NOT (NULLIF(item.section_snapshot->>'section_id', '')::uuid = ANY(saved_run.section_ids_snapshot))
     ) THEN
    RAISE EXCEPTION 'The edited section snapshots do not match the saved timetable scope.' USING ERRCODE = '22023';
  END IF;

  expected_entry_count := jsonb_array_length(payload->'entries');
  IF EXISTS (
    SELECT 1
      FROM jsonb_array_elements(payload->'entries') AS item(entry)
     WHERE NULLIF(item.entry->>'section_id', '')::uuid IS NULL
        OR NOT (NULLIF(item.entry->>'section_id', '')::uuid = ANY(saved_run.section_ids_snapshot))
        OR NULLIF(item.entry->>'day_of_week', '')::smallint IS NULL
        OR NULLIF(item.entry->>'period_number', '')::smallint IS NULL
        OR coalesce(NULLIF(item.entry->>'period_count', '')::smallint, 0) < 1
        OR coalesce(item.entry->>'activity_type', '') NOT IN ('normal', 'library', 'no_class', 'seminar')
        OR (item.entry->>'activity_type' = 'normal' AND (
             NULLIF(item.entry->>'subject_id', '')::uuid IS NULL
             OR NULLIF(item.entry->>'faculty_id', '')::uuid IS NULL
             OR NULLIF(item.entry->>'classroom_id', '')::uuid IS NULL
           ))
        OR (item.entry->>'activity_type' IN ('library', 'no_class', 'seminar') AND (
             NULLIF(item.entry->>'section_activity_assignment_id', '')::uuid IS NULL
             OR NULLIF(item.entry->>'subject_id', '')::uuid IS NOT NULL
             OR NULLIF(item.entry->>'faculty_id', '')::uuid IS NOT NULL
             OR NULLIF(item.entry->>'classroom_id', '')::uuid IS NOT NULL
           ))
  ) THEN
    RAISE EXCEPTION 'An edited entry has invalid section, activity, period, subject, faculty, or classroom values.' USING ERRCODE = '22023';
  END IF;

  SELECT count(*) INTO old_fixed_count
    FROM public.timetable_entries AS entry
   WHERE entry.timetable_run_id = p_run_id
     AND entry.entry_snapshot->>'activity_type' IN ('library', 'no_class', 'seminar');
  SELECT count(*) INTO new_fixed_count
    FROM jsonb_array_elements(payload->'entries') AS item(entry)
   WHERE item.entry->>'activity_type' IN ('library', 'no_class', 'seminar');
  IF old_fixed_count <> new_fixed_count
     OR EXISTS (
       SELECT 1
         FROM public.timetable_entries AS old_entry
        WHERE old_entry.timetable_run_id = p_run_id
          AND old_entry.entry_snapshot->>'activity_type' IN ('library', 'no_class', 'seminar')
          AND NOT EXISTS (
            SELECT 1 FROM jsonb_array_elements(payload->'entries') AS item(new_entry)
             WHERE item.new_entry->>'section_activity_assignment_id' = old_entry.entry_snapshot->>'section_activity_assignment_id'
          )
     )
     OR EXISTS (
       SELECT 1
         FROM jsonb_array_elements(payload->'entries') AS item(new_entry)
         JOIN public.timetable_entries AS old_entry
           ON old_entry.timetable_run_id = p_run_id
          AND old_entry.entry_snapshot->>'section_activity_assignment_id' = item.new_entry->>'section_activity_assignment_id'
        WHERE item.new_entry->>'activity_type' IN ('library', 'no_class', 'seminar')
          AND (
            item.new_entry->>'activity_type' IS DISTINCT FROM old_entry.entry_snapshot->>'activity_type'
            OR item.new_entry->>'section_id' IS DISTINCT FROM old_entry.entry_snapshot->>'section_id'
            OR item.new_entry->>'day_of_week' IS DISTINCT FROM old_entry.entry_snapshot->>'day_of_week'
            OR item.new_entry->>'period_number' IS DISTINCT FROM old_entry.entry_snapshot->>'period_number'
            OR item.new_entry->>'period_count' IS DISTINCT FROM old_entry.entry_snapshot->>'period_count'
          )
     ) THEN
    RAISE EXCEPTION 'Fixed activity entries must remain present, unique, and unchanged.' USING ERRCODE = '22023';
  END IF;

  -- Update snapshot metadata on the same parent row. Creation metadata,
  -- status, generation method, run ID, academic year, and section scope stay intact.
  UPDATE public.timetable_runs
     SET academic_year_name_snapshot = NULLIF(payload->>'academic_year_name_snapshot', ''),
         input_fingerprint = payload->>'input_fingerprint',
         section_snapshots = payload->'section_snapshots',
         teaching_slots_snapshot = payload->'teaching_slots',
         break_slots_snapshot = payload->'break_slots'
   WHERE id = p_run_id;

  -- The parent row lock and this function call's transaction make replacement
  -- atomic. Any insert or constraint failure restores the prior child entries
  -- and parent snapshots when the function statement rolls back.
  DELETE FROM public.timetable_entries WHERE timetable_run_id = p_run_id;
  FOR entry_json IN SELECT item.entry FROM jsonb_array_elements(payload->'entries') AS item(entry)
  LOOP
    INSERT INTO public.timetable_entries (
      id, timetable_run_id, section_id, subject_id, faculty_id, classroom_id,
      day_of_week, start_period, duration_periods, created_at, entry_snapshot
    ) VALUES (
      gen_random_uuid(), p_run_id,
      (entry_json->>'section_id')::uuid,
      NULLIF(entry_json->>'subject_id', '')::uuid,
      NULLIF(entry_json->>'faculty_id', '')::uuid,
      NULLIF(entry_json->>'classroom_id', '')::uuid,
      (entry_json->>'day_of_week')::smallint,
      (entry_json->>'period_number')::smallint,
      (entry_json->>'period_count')::smallint,
      now(), entry_json
    );
    inserted_entry_count := inserted_entry_count + 1;
  END LOOP;

  IF inserted_entry_count <> expected_entry_count THEN
    RAISE EXCEPTION 'Updated % of % timetable entries; rolling back the complete update.', inserted_entry_count, expected_entry_count;
  END IF;
  RETURN p_run_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.update_saved_timetable_run(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_saved_timetable_run(uuid, jsonb) TO authenticated;

COMMIT;
