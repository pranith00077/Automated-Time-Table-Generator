-- Adds named, schedule-bound section activities while retaining the existing
-- one-row-per-teaching-slot conflict model used by fixed section activities.
-- Review and apply manually. No Supabase database is modified by this file.
BEGIN;

DO $$
BEGIN
  IF to_regclass('public.section_activity_assignments') IS NULL
     OR to_regclass('public.time_slots') IS NULL
     OR to_regclass('public.class_sections') IS NULL
     OR to_regclass('public.admin_users') IS NULL THEN
    RAISE EXCEPTION 'Expected section_activity_assignments, time_slots, class_sections, and admin_users tables.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='section_activity_assignments' AND column_name='id' AND data_type='uuid')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='section_activity_assignments' AND column_name='section_id' AND data_type='uuid')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='section_activity_assignments' AND column_name='time_slot_id' AND data_type='uuid')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='section_activity_assignments' AND column_name='day_of_week')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='section_activity_assignments' AND column_name='period_number')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='section_activity_assignments' AND column_name='activity_type')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='time_slots' AND column_name='id' AND data_type='uuid')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='time_slots' AND column_name='period_number')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='time_slots' AND column_name='branch_id' AND data_type='uuid')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='time_slots' AND column_name='day_of_week')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='time_slots' AND column_name='start_time')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='time_slots' AND column_name='end_time')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='time_slots' AND column_name='is_break')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='time_slots' AND column_name='is_demo')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='time_slots' AND column_name='is_enabled')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='class_sections' AND column_name='id' AND data_type='uuid')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='class_sections' AND column_name='branch_id' AND data_type='uuid')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='admin_users' AND column_name='user_id' AND data_type='uuid') THEN
    RAISE EXCEPTION 'Unexpected schema: required section activity, branch schedule, section branch, or administrator columns are missing.';
  END IF;
END $$;

ALTER TABLE public.section_activity_assignments
  ADD COLUMN IF NOT EXISTS custom_activity_id uuid,
  ADD COLUMN IF NOT EXISTS custom_activity_name text;

ALTER TABLE public.section_activity_assignments
  DROP CONSTRAINT IF EXISTS section_activity_assignments_activity_type_check;

ALTER TABLE public.section_activity_assignments
  ADD CONSTRAINT section_activity_assignments_activity_type_check
  CHECK (
    activity_type IN ('library', 'no_class', 'seminar')
    AND (
      (custom_activity_id IS NULL AND custom_activity_name IS NULL)
      OR (
        activity_type = 'seminar'
        AND custom_activity_id IS NOT NULL
        AND custom_activity_name IS NOT NULL
        AND length(btrim(custom_activity_name)) BETWEEN 1 AND 80
      )
    )
  );

CREATE INDEX IF NOT EXISTS section_activity_assignments_custom_activity_idx
  ON public.section_activity_assignments (custom_activity_id)
  WHERE custom_activity_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.save_custom_section_activity(
  p_section_id uuid,
  p_branch_id uuid,
  p_day_of_week smallint,
  p_activity_name text,
  p_start_time time without time zone,
  p_end_time time without time zone,
  p_custom_activity_id uuid DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_activity_id uuid;
  v_name text;
  v_slot_ids uuid[];
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.admin_users AS admin WHERE admin.user_id = auth.uid()
  ) THEN
    RAISE EXCEPTION 'Administrator access is required to save custom section activities.' USING ERRCODE = '42501';
  END IF;

  v_name := btrim(coalesce(p_activity_name, ''));
  IF p_section_id IS NULL OR p_branch_id IS NULL OR p_day_of_week IS NULL OR p_day_of_week NOT BETWEEN 1 AND 6
     OR length(v_name) NOT BETWEEN 1 AND 80 OR p_start_time IS NULL OR p_end_time IS NULL
     OR p_start_time >= p_end_time THEN
    RAISE EXCEPTION 'Enter an activity name up to 80 characters and a valid increasing time range.' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.class_sections AS section
    WHERE section.id = p_section_id AND section.branch_id = p_branch_id
  ) THEN
    RAISE EXCEPTION 'The selected section does not belong to the selected branch.' USING ERRCODE = '23514';
  END IF;

  -- Serialize assignments within this section so concurrent range edits cannot
  -- pass the overlap check at the same time.
  PERFORM 1 FROM public.class_sections AS section
  WHERE section.id = p_section_id
  FOR UPDATE;

  IF p_custom_activity_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.section_activity_assignments AS existing
    WHERE existing.custom_activity_id = p_custom_activity_id
      AND existing.section_id = p_section_id
      AND existing.activity_type = 'seminar'
      AND existing.custom_activity_name IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'The custom activity to edit was not found in the selected section.' USING ERRCODE = '23514';
  END IF;

  IF p_custom_activity_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.section_activity_assignments AS existing
    WHERE existing.custom_activity_id = p_custom_activity_id
      AND existing.section_id <> p_section_id
  ) THEN
    RAISE EXCEPTION 'The custom activity identifier is associated with another section.' USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.time_slots AS slot
    WHERE slot.branch_id = p_branch_id AND slot.day_of_week = p_day_of_week
      AND slot.is_demo IS FALSE AND slot.is_break IS FALSE AND slot.is_enabled IS TRUE AND slot.start_time = p_start_time
  ) OR NOT EXISTS (
    SELECT 1 FROM public.time_slots AS slot
    WHERE slot.branch_id = p_branch_id AND slot.day_of_week = p_day_of_week
      AND slot.is_demo IS FALSE AND slot.is_break IS FALSE AND slot.is_enabled IS TRUE AND slot.end_time = p_end_time
  ) THEN
    RAISE EXCEPTION 'Custom activity times must match configured teaching-class boundaries for this branch and day.' USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.time_slots AS slot
    WHERE slot.branch_id = p_branch_id AND slot.day_of_week = p_day_of_week
      AND slot.is_demo IS FALSE AND slot.is_break IS FALSE AND slot.is_enabled IS TRUE
      AND slot.start_time < p_end_time AND slot.end_time > p_start_time
      AND (slot.start_time < p_start_time OR slot.end_time > p_end_time)
  ) THEN
    RAISE EXCEPTION 'The custom activity range must align with complete configured teaching classes.' USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.time_slots AS slot
    WHERE slot.branch_id = p_branch_id AND slot.day_of_week = p_day_of_week
      AND slot.is_demo IS FALSE AND slot.is_break IS FALSE AND slot.is_enabled IS FALSE
      AND slot.start_time < p_end_time AND slot.end_time > p_start_time
  ) THEN
    RAISE EXCEPTION 'Custom activity ranges cannot span disabled teaching classes.' USING ERRCODE = '23514';
  END IF;

  SELECT array_agg(slot.id ORDER BY slot.start_time, slot.end_time, slot.period_number)
    INTO v_slot_ids
  FROM public.time_slots AS slot
  WHERE slot.branch_id = p_branch_id AND slot.day_of_week = p_day_of_week
    AND slot.is_demo IS FALSE AND slot.is_break IS FALSE AND slot.is_enabled IS TRUE
    AND slot.start_time >= p_start_time AND slot.end_time <= p_end_time;

  IF coalesce(cardinality(v_slot_ids), 0) = 0 THEN
    RAISE EXCEPTION 'The selected range does not contain a configured teaching class.' USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.section_activity_assignments AS existing
    WHERE existing.section_id = p_section_id
      AND existing.day_of_week = p_day_of_week
      AND existing.time_slot_id = ANY(v_slot_ids)
      AND (p_custom_activity_id IS NULL OR existing.custom_activity_id IS DISTINCT FROM p_custom_activity_id)
  ) THEN
    RAISE EXCEPTION 'The selected range overlaps another fixed activity in this section.' USING ERRCODE = '23505';
  END IF;

  v_activity_id := coalesce(p_custom_activity_id, gen_random_uuid());
  IF p_custom_activity_id IS NOT NULL THEN
    DELETE FROM public.section_activity_assignments AS existing
    WHERE existing.custom_activity_id = p_custom_activity_id
      AND existing.section_id = p_section_id;
  END IF;

  INSERT INTO public.section_activity_assignments (
    section_id, time_slot_id, day_of_week, period_number, activity_type,
    custom_activity_id, custom_activity_name
  )
  SELECT p_section_id, slot.id, p_day_of_week, slot.period_number, 'seminar',
         v_activity_id, v_name
  FROM public.time_slots AS slot
  WHERE slot.id = ANY(v_slot_ids)
  ORDER BY slot.start_time, slot.end_time, slot.period_number;

  RETURN v_activity_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.delete_custom_section_activity(
  p_custom_activity_id uuid,
  p_section_id uuid
) RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_deleted integer;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.admin_users AS admin WHERE admin.user_id = auth.uid()
  ) THEN
    RAISE EXCEPTION 'Administrator access is required to delete custom section activities.' USING ERRCODE = '42501';
  END IF;

  IF p_custom_activity_id IS NULL OR p_section_id IS NULL THEN
    RAISE EXCEPTION 'A custom activity and section are required.' USING ERRCODE = '22023';
  END IF;

  PERFORM 1 FROM public.class_sections AS section
  WHERE section.id = p_section_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The selected section was not found.' USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.section_activity_assignments AS existing
    WHERE existing.custom_activity_id = p_custom_activity_id
      AND existing.section_id = p_section_id
      AND existing.activity_type = 'seminar'
      AND existing.custom_activity_name IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'The custom activity was not found in the selected section.' USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.section_activity_assignments AS existing
    WHERE existing.custom_activity_id = p_custom_activity_id
      AND existing.section_id <> p_section_id
  ) THEN
    RAISE EXCEPTION 'The custom activity identifier is associated with another section.' USING ERRCODE = '23514';
  END IF;

  DELETE FROM public.section_activity_assignments AS existing
  WHERE existing.custom_activity_id = p_custom_activity_id;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

ALTER FUNCTION public.save_custom_section_activity(uuid, uuid, smallint, text, time without time zone, time without time zone, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.save_custom_section_activity(uuid, uuid, smallint, text, time without time zone, time without time zone, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_custom_section_activity(uuid, uuid, smallint, text, time without time zone, time without time zone, uuid) TO authenticated;
ALTER FUNCTION public.delete_custom_section_activity(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.delete_custom_section_activity(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_custom_section_activity(uuid, uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
