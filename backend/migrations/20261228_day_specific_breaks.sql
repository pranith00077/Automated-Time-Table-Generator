BEGIN;

ALTER TABLE public.time_slots
  ADD COLUMN IF NOT EXISTS is_enabled boolean NOT NULL DEFAULT true;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.time_slots'::regclass
       AND conname = 'time_slots_disabled_rows_are_breaks_check'
  ) THEN
    ALTER TABLE public.time_slots
      ADD CONSTRAINT time_slots_disabled_rows_are_breaks_check
      CHECK (is_enabled OR is_break);
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.save_day_specific_time_slots(p_day_periods jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  selected_days smallint[];
  staged_max integer;
BEGIN
  IF p_day_periods IS NULL OR jsonb_typeof(p_day_periods) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_day_periods) = 0 THEN
    RAISE EXCEPTION 'At least one day-specific schedule block is required.' USING ERRCODE = '22023';
  END IF;

  DROP TABLE IF EXISTS pg_temp._day_slots_desired;
  CREATE TEMP TABLE _day_slots_desired ON COMMIT DROP AS
  WITH raw AS (
    SELECT (item.value->>'day_of_week')::smallint AS day_of_week,
           (item.value->>'slot_order')::smallint AS slot_order,
           NULLIF(item.value->>'period_number', '')::smallint AS supplied_period_number,
           (item.value->>'start_time')::time AS start_time,
           (item.value->>'end_time')::time AS end_time,
           (item.value->>'is_break')::boolean AS is_break,
           coalesce((item.value->>'is_enabled')::boolean, true) AS is_enabled,
           item.ordinality::smallint AS input_order
      FROM jsonb_array_elements(p_day_periods) WITH ORDINALITY AS item(value, ordinality)
  ), numbered AS (
    SELECT *,
           row_number() OVER (PARTITION BY day_of_week ORDER BY slot_order)::smallint AS expected_slot_order,
           sum(CASE WHEN is_break IS FALSE THEN 1 ELSE 0 END)
             OVER (PARTITION BY day_of_week ORDER BY slot_order)::smallint AS expected_period_number,
           max(end_time) FILTER (WHERE is_enabled)
             OVER (PARTITION BY day_of_week ORDER BY slot_order ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS previous_enabled_end
      FROM raw
  )
  SELECT day_of_week, slot_order, start_time, end_time, is_break,
         CASE WHEN is_break THEN NULL ELSE expected_period_number END AS period_number,
         is_enabled
    FROM numbered
   WHERE day_of_week BETWEEN 1 AND 6
     AND slot_order = expected_slot_order
     AND is_break IS NOT NULL
     AND start_time IS NOT NULL AND end_time IS NOT NULL AND end_time > start_time
     AND (is_break OR is_enabled)
     AND (NOT is_enabled OR previous_enabled_end IS NULL OR start_time >= previous_enabled_end)
     AND supplied_period_number IS NOT DISTINCT FROM CASE WHEN is_break THEN NULL ELSE expected_period_number END;

  IF (SELECT count(*) FROM _day_slots_desired) <> jsonb_array_length(p_day_periods) THEN
    RAISE EXCEPTION 'Day schedules need sequential slot orders and teaching periods, valid times, and no overlap between enabled slots.' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM _day_slots_desired WHERE NOT is_break AND NOT is_enabled) THEN
    RAISE EXCEPTION 'Teaching periods cannot be disabled.' USING ERRCODE = '22023';
  END IF;
  SELECT array_agg(DISTINCT day_of_week ORDER BY day_of_week) INTO selected_days FROM _day_slots_desired;

  DROP TABLE IF EXISTS pg_temp._day_slots_availability_map;
  CREATE TEMP TABLE _day_slots_availability_map ON COMMIT DROP AS
  SELECT a.id AS availability_id, a.faculty_id, a.day_of_week,
         s.id AS time_slot_id, d.period_number AS new_period_number
    FROM public.faculty_availability AS a
    LEFT JOIN public.time_slots AS s
      ON s.is_demo IS FALSE AND s.day_of_week = a.day_of_week
     AND s.is_break IS FALSE AND s.period_number = a.period_number
    LEFT JOIN _day_slots_desired AS d
      ON d.day_of_week = s.day_of_week AND d.slot_order = s.slot_order;
  IF EXISTS (SELECT 1 FROM _day_slots_availability_map
              WHERE time_slot_id IS NULL OR new_period_number IS NULL
                 OR NOT (day_of_week = ANY(selected_days))) THEN
    RAISE EXCEPTION 'Schedule edit would orphan or move a saved faculty availability row. Resolve availability for removed or break blocks first.' USING ERRCODE = '23503';
  END IF;

  DROP TABLE IF EXISTS pg_temp._day_slots_activity_map;
  CREATE TEMP TABLE _day_slots_activity_map ON COMMIT DROP AS
  SELECT a.id AS activity_id, a.time_slot_id, s.day_of_week, s.is_break,
         d.period_number AS new_period_number
    FROM public.section_activity_assignments AS a
    LEFT JOIN public.time_slots AS s ON s.id = a.time_slot_id AND s.is_demo IS FALSE
    LEFT JOIN _day_slots_desired AS d ON d.day_of_week = s.day_of_week AND d.slot_order = s.slot_order;
  IF EXISTS (SELECT 1 FROM _day_slots_activity_map
              WHERE day_of_week IS NULL OR is_break IS DISTINCT FROM false
                 OR new_period_number IS NULL OR NOT (day_of_week = ANY(selected_days))) THEN
    RAISE EXCEPTION 'Schedule edit would orphan or move a fixed section activity. Move or remove that activity first.' USING ERRCODE = '23503';
  END IF;

  SELECT max(period_number) INTO staged_max FROM (
    SELECT period_number FROM public.time_slots WHERE is_demo IS FALSE AND is_break IS FALSE
    UNION ALL SELECT period_number FROM public.faculty_availability
    UNION ALL SELECT period_number FROM public.section_activity_assignments
  ) AS values_to_stage;
  IF coalesce(staged_max, 0) > 31000 THEN
    RAISE EXCEPTION 'A period number is too large for safe transactional staging.' USING ERRCODE = '22003';
  END IF;
  UPDATE public.time_slots SET period_number = period_number + 1000 WHERE is_demo IS FALSE AND is_break IS FALSE;
  UPDATE public.faculty_availability SET period_number = period_number + 1000;
  UPDATE public.section_activity_assignments SET period_number = period_number + 1000;

  UPDATE public.time_slots AS s
     SET slot_order = d.slot_order, period_number = d.period_number,
         start_time = d.start_time, end_time = d.end_time,
         is_break = d.is_break, is_enabled = d.is_enabled
    FROM _day_slots_desired AS d
   WHERE s.is_demo IS FALSE AND s.day_of_week = d.day_of_week AND s.slot_order = d.slot_order;
  INSERT INTO public.time_slots (day_of_week, slot_order, period_number, start_time, end_time, is_break, is_enabled, is_demo)
  SELECT d.day_of_week, d.slot_order, d.period_number, d.start_time, d.end_time, d.is_break, d.is_enabled, false
    FROM _day_slots_desired AS d
   WHERE NOT EXISTS (SELECT 1 FROM public.time_slots AS s
                      WHERE s.is_demo IS FALSE AND s.day_of_week = d.day_of_week AND s.slot_order = d.slot_order);

  UPDATE public.faculty_availability AS a SET period_number = m.new_period_number
    FROM _day_slots_availability_map AS m WHERE a.id = m.availability_id;
  UPDATE public.section_activity_assignments AS a
     SET day_of_week = m.day_of_week, period_number = m.new_period_number, updated_at = now()
    FROM _day_slots_activity_map AS m WHERE a.id = m.activity_id;

  IF EXISTS (
    SELECT 1 FROM public.time_slots AS s
     WHERE s.is_demo IS FALSE
       AND (NOT (s.day_of_week = ANY(selected_days)) OR NOT EXISTS (
         SELECT 1 FROM _day_slots_desired AS d WHERE d.day_of_week = s.day_of_week AND d.slot_order = s.slot_order))
       AND (EXISTS (SELECT 1 FROM public.faculty_availability AS a WHERE a.day_of_week = s.day_of_week AND a.period_number = s.period_number)
         OR EXISTS (SELECT 1 FROM public.section_activity_assignments AS a WHERE a.time_slot_id = s.id))
  ) THEN
    RAISE EXCEPTION 'An obsolete schedule row is still referenced and cannot be removed safely.' USING ERRCODE = '23503';
  END IF;
  DELETE FROM public.time_slots AS s
   WHERE s.is_demo IS FALSE AND (NOT (s.day_of_week = ANY(selected_days)) OR NOT EXISTS (
     SELECT 1 FROM _day_slots_desired AS d WHERE d.day_of_week = s.day_of_week AND d.slot_order = s.slot_order));
END;
$$;

REVOKE ALL ON FUNCTION public.save_day_specific_time_slots(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.save_day_specific_time_slots(jsonb) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
