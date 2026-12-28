-- Versioned timetable snapshots for the existing timetable_runs and
-- timetable_entries tables. Review the schema checks below before execution.
-- This migration is transactional; a failure rolls back all schema changes.
BEGIN;

DO $$
DECLARE
  required_column record;
  status_default text;
  status_checks text;
  generation_method_default text;
  generation_method_checks text;
  section_fk_exists boolean;
  run_fk_exists boolean;
  function_owner_bypasses_rls boolean;
BEGIN
  IF to_regclass('public.timetable_runs') IS NULL
     OR to_regclass('public.timetable_entries') IS NULL THEN
    RAISE EXCEPTION 'Expected existing public.timetable_runs and public.timetable_entries tables.';
  END IF;
  IF to_regclass('public.class_sections') IS NULL THEN
    RAISE EXCEPTION 'Expected public.class_sections because timetable_runs.section_id must retain its existing section foreign key.';
  END IF;

  -- Fail before changing anything if one of the supplied base-column types
  -- differs from the deployed schema.
  FOR required_column IN
    SELECT * FROM (VALUES
      ('timetable_runs', 'id', 'uuid'),
      ('timetable_runs', 'academic_year_id', 'uuid'),
      ('timetable_runs', 'section_id', 'uuid'),
      ('timetable_runs', 'run_name', 'text'),
      ('timetable_runs', 'status', 'text'),
      ('timetable_runs', 'generation_method', 'text'),
      ('timetable_runs', 'created_at', 'timestamp with time zone'),
      ('timetable_entries', 'id', 'uuid'),
      ('timetable_entries', 'timetable_run_id', 'uuid'),
      ('timetable_entries', 'section_id', 'uuid'),
      ('timetable_entries', 'subject_id', 'uuid'),
      ('timetable_entries', 'faculty_id', 'uuid'),
      ('timetable_entries', 'classroom_id', 'uuid'),
      ('timetable_entries', 'day_of_week', 'smallint'),
      ('timetable_entries', 'start_period', 'smallint'),
      ('timetable_entries', 'duration_periods', 'smallint'),
      ('timetable_entries', 'created_at', 'timestamp with time zone')
    ) AS expected(table_name, column_name, data_type)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns AS col
      WHERE col.table_schema = 'public'
        AND col.table_name = required_column.table_name
        AND col.column_name = required_column.column_name
        AND col.data_type = required_column.data_type
    ) THEN
      RAISE EXCEPTION 'Unexpected schema: public.%.% must exist with type %, but it does not.',
        required_column.table_name, required_column.column_name, required_column.data_type;
    END IF;
  END LOOP;

  SELECT col.column_default
    INTO status_default
    FROM information_schema.columns AS col
   WHERE col.table_schema = 'public'
     AND col.table_name = 'timetable_runs'
     AND col.column_name = 'status';
  SELECT string_agg(pg_get_constraintdef(con.oid), '; ')
    INTO status_checks
    FROM pg_constraint AS con
   WHERE con.conrelid = 'public.timetable_runs'::regclass
     AND con.contype = 'c'
     AND pg_get_constraintdef(con.oid) ~* '\mstatus\M';
  SELECT string_agg(pg_get_constraintdef(con.oid), '; ')
    INTO generation_method_checks
    FROM pg_constraint AS con
   WHERE con.conrelid = 'public.timetable_runs'::regclass
     AND con.contype = 'c'
     AND pg_get_constraintdef(con.oid) ~* '\mgeneration_method\M';
  SELECT col.column_default
    INTO generation_method_default
    FROM information_schema.columns AS col
   WHERE col.table_schema = 'public'
     AND col.table_name = 'timetable_runs'
     AND col.column_name = 'generation_method';

  IF status_checks IS NOT NULL
     AND position('''draft''' IN status_checks) = 0 THEN
    RAISE EXCEPTION 'Unexpected schema: the timetable_runs.status CHECK constraint does not allow the required saved status draft (%).', status_checks;
  END IF;
  IF generation_method_checks IS NOT NULL
     AND position('''ortools''' IN generation_method_checks) = 0 THEN
    RAISE EXCEPTION 'Unexpected schema: the timetable_runs.generation_method CHECK constraint does not allow ortools (%).', generation_method_checks;
  END IF;
  RAISE NOTICE 'Observed timetable_runs.status default %, generation_method default %; inserts explicitly use draft and ortools. Status CHECK: %; generation_method CHECK: %',
    coalesce(status_default, '(none)'), coalesce(generation_method_default, '(none)'),
    coalesce(status_checks, '(none)'), coalesce(generation_method_checks, '(none)');

  -- Existing foreign keys are required and retained. No replacement or
  -- duplicate FK is created by this migration.
  SELECT EXISTS (
    SELECT 1
      FROM pg_constraint AS con
      JOIN pg_attribute AS src ON src.attrelid = con.conrelid AND src.attname = 'timetable_run_id'
      JOIN pg_attribute AS dst ON dst.attrelid = con.confrelid AND dst.attname = 'id'
     WHERE con.contype = 'f'
       AND con.conrelid = 'public.timetable_entries'::regclass
       AND con.confrelid = 'public.timetable_runs'::regclass
       AND con.conkey = ARRAY[src.attnum]::smallint[]
       AND con.confkey = ARRAY[dst.attnum]::smallint[]
  ) INTO run_fk_exists;
  IF NOT run_fk_exists THEN
    RAISE EXCEPTION 'Unexpected schema: timetable_entries.timetable_run_id must already reference timetable_runs.id. No duplicate FK will be created.';
  END IF;

  SELECT EXISTS (
    SELECT 1
      FROM pg_constraint AS con
      JOIN pg_attribute AS src ON src.attrelid = con.conrelid AND src.attname = 'section_id'
      JOIN pg_attribute AS dst ON dst.attrelid = con.confrelid AND dst.attname = 'id'
     WHERE con.contype = 'f'
       AND con.conrelid = 'public.timetable_runs'::regclass
       AND con.confrelid = 'public.class_sections'::regclass
       AND con.conkey = ARRAY[src.attnum]::smallint[]
       AND con.confkey = ARRAY[dst.attnum]::smallint[]
  ) INTO section_fk_exists;
  IF NOT section_fk_exists THEN
    RAISE EXCEPTION 'Unexpected schema: timetable_runs.section_id must already reference class_sections.id.';
  END IF;

  IF to_regclass('public.admin_users') IS NULL OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns AS col
     WHERE col.table_schema = 'public' AND col.table_name = 'admin_users'
       AND col.column_name = 'user_id' AND col.data_type = 'uuid'
  ) THEN
    RAISE EXCEPTION 'Unexpected schema: public.admin_users.user_id UUID is required for administrator authorization.';
  END IF;

  SELECT role.rolbypassrls INTO function_owner_bypasses_rls
    FROM pg_roles AS role WHERE role.rolname = current_user;
  IF EXISTS (
    SELECT 1 FROM pg_class AS rel
     WHERE rel.oid IN ('public.timetable_runs'::regclass, 'public.timetable_entries'::regclass)
       AND rel.relforcerowsecurity
  ) AND NOT coalesce(function_owner_bypasses_rls, false) THEN
    RAISE EXCEPTION 'Unexpected security configuration: a table forces RLS and the migration/function owner does not have BYPASSRLS; review the function security design.';
  END IF;
END $$;

-- Only add snapshot/version metadata; the existing identity, time, and
-- relationship columns remain the canonical storage columns.
ALTER TABLE public.timetable_runs
  ADD COLUMN IF NOT EXISTS save_request_id uuid,
  ADD COLUMN IF NOT EXISTS academic_year_name_snapshot text,
  ADD COLUMN IF NOT EXISTS input_fingerprint text,
  ADD COLUMN IF NOT EXISTS scope_key text,
  ADD COLUMN IF NOT EXISTS version_number integer,
  ADD COLUMN IF NOT EXISTS section_ids_snapshot uuid[],
  ADD COLUMN IF NOT EXISTS section_snapshots jsonb,
  ADD COLUMN IF NOT EXISTS teaching_slots_snapshot jsonb,
  ADD COLUMN IF NOT EXISTS break_slots_snapshot jsonb,
  ADD COLUMN IF NOT EXISTS created_by uuid;

ALTER TABLE public.timetable_entries
  ADD COLUMN IF NOT EXISTS entry_snapshot jsonb;

-- Section activities have no subject, faculty, or room. Keep their existing
-- foreign keys (NULL bypasses an FK check) while allowing those valid NULLs.
ALTER TABLE public.timetable_entries
  ALTER COLUMN subject_id DROP NOT NULL,
  ALTER COLUMN faculty_id DROP NOT NULL,
  ALTER COLUMN classroom_id DROP NOT NULL;

-- Explicitly reject additional required columns that an INSERT would not
-- populate. Defaults and nullable columns are retained and remain usable.
DO $$
DECLARE
  unexpected_columns text;
BEGIN
  SELECT string_agg(format('%I.%I', required.table_name, required.column_name), ', ')
    INTO unexpected_columns
    FROM (
      SELECT 'timetable_runs'::text AS table_name, col.column_name
        FROM information_schema.columns AS col
       WHERE col.table_schema = 'public' AND col.table_name = 'timetable_runs'
         AND col.is_nullable = 'NO' AND col.column_default IS NULL
         AND col.column_name NOT IN ('id', 'academic_year_id', 'section_id', 'run_name', 'created_at')
      UNION ALL
      SELECT 'timetable_entries'::text AS table_name, col.column_name
        FROM information_schema.columns AS col
       WHERE col.table_schema = 'public' AND col.table_name = 'timetable_entries'
         AND col.is_nullable = 'NO' AND col.column_default IS NULL
         AND col.column_name NOT IN (
           'id', 'timetable_run_id', 'section_id', 'subject_id', 'faculty_id',
           'classroom_id', 'day_of_week', 'start_period', 'duration_periods', 'created_at'
         )
    ) AS required;
  IF unexpected_columns IS NOT NULL THEN
    RAISE EXCEPTION 'Unexpected schema: these extra NOT NULL columns have no default and are not populated by this migration: %.', unexpected_columns;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS timetable_runs_save_request_id_uidx
  ON public.timetable_runs (save_request_id)
  WHERE save_request_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS timetable_runs_scope_version_uidx
  ON public.timetable_runs (scope_key, version_number)
  WHERE scope_key IS NOT NULL AND version_number IS NOT NULL;
CREATE INDEX IF NOT EXISTS timetable_runs_created_at_idx
  ON public.timetable_runs (created_at DESC);
CREATE INDEX IF NOT EXISTS timetable_entries_saved_run_idx
  ON public.timetable_entries (timetable_run_id, day_of_week, start_period);

ALTER TABLE public.timetable_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.timetable_entries ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
     WHERE schemaname = 'public' AND tablename = 'timetable_runs'
       AND policyname = 'Admins can read saved timetable runs'
  ) THEN
    CREATE POLICY "Admins can read saved timetable runs"
      ON public.timetable_runs FOR SELECT TO authenticated
      USING (EXISTS (
        SELECT 1 FROM public.admin_users AS admin WHERE admin.user_id = auth.uid()
      ));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
     WHERE schemaname = 'public' AND tablename = 'timetable_entries'
       AND policyname = 'Admins can read saved timetable entries'
  ) THEN
    CREATE POLICY "Admins can read saved timetable entries"
      ON public.timetable_entries FOR SELECT TO authenticated
      USING (EXISTS (
        SELECT 1 FROM public.admin_users AS admin WHERE admin.user_id = auth.uid()
      ));
  END IF;
END $$;

GRANT SELECT ON public.timetable_runs TO authenticated;
GRANT SELECT ON public.timetable_entries TO authenticated;

CREATE OR REPLACE FUNCTION public.save_timetable_run(payload jsonb)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  request_id uuid;
  run_id uuid;
  academic_year_id_value uuid;
  selected_section_ids uuid[];
  scope_key_value text;
  version_value integer;
  representative_section_id uuid;
  generated_run_name text;
  entry_json jsonb;
  inserted_entries integer := 0;
  entries_expected integer;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.admin_users AS admin WHERE admin.user_id = auth.uid()
  ) THEN
    RAISE EXCEPTION 'Administrator access is required to save a timetable.' USING ERRCODE = '42501';
  END IF;

  IF jsonb_typeof(payload) IS DISTINCT FROM 'object'
     OR jsonb_typeof(payload->'section_ids') IS DISTINCT FROM 'array'
     OR CASE WHEN jsonb_typeof(payload->'section_ids') = 'array'
             THEN jsonb_array_length(payload->'section_ids') = 0 ELSE true END
     OR jsonb_typeof(payload->'section_snapshots') IS DISTINCT FROM 'array'
     OR jsonb_typeof(payload->'entries') IS DISTINCT FROM 'array'
     OR CASE WHEN jsonb_typeof(payload->'entries') = 'array'
             THEN jsonb_array_length(payload->'entries') = 0 ELSE true END
     OR jsonb_typeof(payload->'teaching_slots') IS DISTINCT FROM 'array'
     OR jsonb_typeof(payload->'break_slots') IS DISTINCT FROM 'array'
     OR coalesce(payload->>'input_fingerprint', '') !~ '^[0-9a-fA-F]{64}$' THEN
    RAISE EXCEPTION 'The timetable save payload is incomplete or invalid.' USING ERRCODE = '22023';
  END IF;

  request_id := NULLIF(payload->>'save_request_id', '')::uuid;
  academic_year_id_value := NULLIF(payload->>'academic_year_id', '')::uuid;
  IF request_id IS NULL OR academic_year_id_value IS NULL THEN
    RAISE EXCEPTION 'The save request ID and academic year ID are required.' USING ERRCODE = '22023';
  END IF;

  SELECT array_agg(item.value::uuid ORDER BY item.value::uuid)
    INTO selected_section_ids
    FROM jsonb_array_elements_text(payload->'section_ids') AS item(value);
  IF selected_section_ids IS NULL OR cardinality(selected_section_ids) <> (
    SELECT count(DISTINCT item.value::uuid)
      FROM jsonb_array_elements_text(payload->'section_ids') AS item(value)
  ) THEN
    RAISE EXCEPTION 'Selected section IDs must be valid and unique.' USING ERRCODE = '22023';
  END IF;

  IF jsonb_array_length(payload->'section_snapshots') <> cardinality(selected_section_ids)
     OR (SELECT count(DISTINCT NULLIF(item.section_snapshot->>'section_id', '')::uuid)
           FROM jsonb_array_elements(payload->'section_snapshots') AS item(section_snapshot)) <> cardinality(selected_section_ids)
     OR EXISTS (
       SELECT 1
         FROM jsonb_array_elements(payload->'section_snapshots') AS item(section_snapshot)
        WHERE NULLIF(item.section_snapshot->>'section_id', '')::uuid IS NULL
           OR NOT (NULLIF(item.section_snapshot->>'section_id', '')::uuid = ANY(selected_section_ids))
     ) THEN
    RAISE EXCEPTION 'Section snapshots must match the selected sections exactly.' USING ERRCODE = '22023';
  END IF;

  entries_expected := jsonb_array_length(payload->'entries');
  IF EXISTS (
    SELECT 1
      FROM jsonb_array_elements(payload->'entries') AS item(entry)
     WHERE NULLIF(item.entry->>'section_id', '')::uuid IS NULL
        OR NOT (NULLIF(item.entry->>'section_id', '')::uuid = ANY(selected_section_ids))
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
    RAISE EXCEPTION 'One or more entries have invalid section, slot, activity, or resource IDs.' USING ERRCODE = '22023';
  END IF;

  -- Serializes retries by request ID and versions by the sorted academic-year
  -- and section scope. Existing rows are never replaced or deleted.
  PERFORM pg_advisory_xact_lock(hashtextextended(request_id::text, 0));
  SELECT run.id INTO run_id
    FROM public.timetable_runs AS run
   WHERE run.save_request_id = request_id;
  IF run_id IS NOT NULL THEN
    RETURN run_id;
  END IF;

  scope_key_value := academic_year_id_value::text || ':' || array_to_string(selected_section_ids, ',');
  PERFORM pg_advisory_xact_lock(hashtextextended(scope_key_value, 0));
  SELECT coalesce(max(run.version_number), 0) + 1
    INTO version_value
    FROM public.timetable_runs AS run
   WHERE run.scope_key = scope_key_value;

  representative_section_id := selected_section_ids[1];
  generated_run_name := format(
    'Timetable %s - %s - v%s',
    coalesce(nullif(payload->>'academic_year_name_snapshot', ''), academic_year_id_value::text),
    (SELECT string_agg(coalesce(nullif(item.section_snapshot->>'section_name', ''), item.section_snapshot->>'section_id'), ', ' ORDER BY item.section_snapshot->>'section_name')
       FROM jsonb_array_elements(payload->'section_snapshots') AS item(section_snapshot)),
    version_value
  );

  run_id := gen_random_uuid();
  INSERT INTO public.timetable_runs (
    id, academic_year_id, section_id, run_name, status, generation_method, created_at,
    save_request_id, academic_year_name_snapshot, input_fingerprint,
    scope_key, version_number, section_ids_snapshot, section_snapshots,
    teaching_slots_snapshot, break_slots_snapshot, created_by
  ) VALUES (
    run_id, academic_year_id_value, representative_section_id, generated_run_name, 'draft', 'ortools', now(),
    request_id, nullif(payload->>'academic_year_name_snapshot', ''), payload->>'input_fingerprint',
    scope_key_value, version_value, selected_section_ids, payload->'section_snapshots',
    payload->'teaching_slots', payload->'break_slots', auth.uid()
  );

  FOR entry_json IN SELECT item.entry FROM jsonb_array_elements(payload->'entries') AS item(entry)
  LOOP
    INSERT INTO public.timetable_entries (
      id, timetable_run_id, section_id, subject_id, faculty_id, classroom_id,
      day_of_week, start_period, duration_periods, created_at, entry_snapshot
    ) VALUES (
      gen_random_uuid(), run_id,
      (entry_json->>'section_id')::uuid,
      NULLIF(entry_json->>'subject_id', '')::uuid,
      NULLIF(entry_json->>'faculty_id', '')::uuid,
      NULLIF(entry_json->>'classroom_id', '')::uuid,
      (entry_json->>'day_of_week')::smallint,
      (entry_json->>'period_number')::smallint,
      (entry_json->>'period_count')::smallint,
      now(),
      entry_json
    );
    inserted_entries := inserted_entries + 1;
  END LOOP;

  IF inserted_entries <> entries_expected THEN
    RAISE EXCEPTION 'Saved % of % timetable entries; rolling back the complete save.', inserted_entries, entries_expected;
  END IF;
  RETURN run_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.save_timetable_run(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_timetable_run(jsonb) TO authenticated;

COMMIT;
