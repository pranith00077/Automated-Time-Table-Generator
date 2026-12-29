-- Replace the schedule-saving functions with day-scoped availability remapping.
-- Time-slot and section-activity uniqueness is deferred under the verified
-- constraint names; faculty availability remains immediately unique and is
-- deleted/reinserted around period updates with original row identity preserved.
BEGIN;

CREATE OR REPLACE FUNCTION public.save_time_slots(p_days smallint[], p_periods jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
BEGIN
  -- Serialize both schedule-save entry points for a consistent rename.
  PERFORM pg_advisory_xact_lock(20261227, 1);
  SET CONSTRAINTS
    section_activity_assignments_section_day_period_uidx,
    time_slots_is_demo_day_period_key
  DEFERRED;

  IF p_days IS NULL OR cardinality(p_days) = 0
     OR EXISTS (SELECT 1 FROM unnest(p_days) AS days(day_value) WHERE day_value < 1 OR day_value > 6)
     OR cardinality(p_days) <> (SELECT count(DISTINCT day_value) FROM unnest(p_days) AS days(day_value)) THEN
    RAISE EXCEPTION 'Select unique working days from Monday through Saturday.' USING ERRCODE = '22023';
  END IF;
  IF p_periods IS NULL OR jsonb_typeof(p_periods) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_periods) = 0 THEN
    RAISE EXCEPTION 'At least one configured schedule block is required.' USING ERRCODE = '22023';
  END IF;

  DROP TABLE IF EXISTS pg_temp._save_time_slots_desired;
  CREATE TEMP TABLE _save_time_slots_desired ON COMMIT DROP AS
  WITH raw AS (
    SELECT
      (item.value->>'slot_order')::smallint AS slot_order,
      (item.value->>'is_break')::boolean AS is_break,
      (item.value->>'start_time')::time AS start_time,
      (item.value->>'end_time')::time AS end_time,
      NULLIF(item.value->>'period_number', '')::smallint AS supplied_period_number,
      item.ordinality::smallint AS expected_slot_order
    FROM jsonb_array_elements(p_periods) WITH ORDINALITY AS item(value, ordinality)
  ), numbered AS (
    SELECT *,
      CASE WHEN is_break THEN NULL ELSE
        sum(CASE WHEN is_break IS FALSE THEN 1 ELSE 0 END)
          OVER (ORDER BY expected_slot_order ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)::smallint
      END AS expected_period_number,
      lag(end_time) OVER (ORDER BY expected_slot_order) AS previous_end_time
    FROM raw
  )
  SELECT slot_order, is_break, start_time, end_time, expected_period_number AS period_number
    FROM numbered
   WHERE slot_order = expected_slot_order
     AND is_break IS NOT NULL
     AND start_time IS NOT NULL AND end_time IS NOT NULL
     AND end_time > start_time
     AND (previous_end_time IS NULL OR start_time >= previous_end_time)
     AND supplied_period_number IS NOT DISTINCT FROM expected_period_number;

  IF (SELECT count(*) FROM _save_time_slots_desired) <> jsonb_array_length(p_periods) THEN
    RAISE EXCEPTION 'Schedule blocks must have sequential slot_order, sequential teaching periods excluding breaks, valid times, and no overlaps.' USING ERRCODE = '22023';
  END IF;

  DROP TABLE IF EXISTS pg_temp._save_time_slots_availability_map;
  CREATE TEMP TABLE _save_time_slots_availability_map ON COMMIT DROP AS
  SELECT availability.id AS availability_id,
         availability.faculty_id,
         availability.day_of_week,
         availability.period_number,
         availability.is_available,
         slot.id AS time_slot_id,
         desired.period_number AS new_period_number
    FROM public.faculty_availability AS availability
    LEFT JOIN public.time_slots AS slot
      ON slot.is_demo IS FALSE
     AND slot.is_break IS FALSE
     AND slot.day_of_week = availability.day_of_week
     AND slot.period_number = availability.period_number
    LEFT JOIN _save_time_slots_desired AS desired
      ON desired.slot_order = slot.slot_order
   WHERE availability.day_of_week = ANY(p_days);

  IF EXISTS (
    SELECT 1 FROM _save_time_slots_availability_map
     WHERE time_slot_id IS NULL
        OR new_period_number IS NULL
  ) THEN
    RAISE EXCEPTION 'Schedule edit would orphan or move a saved faculty availability row. Resolve availability for removed/break blocks first.' USING ERRCODE = '23503';
  END IF;
  IF EXISTS (
    SELECT 1 FROM _save_time_slots_availability_map
     GROUP BY faculty_id, day_of_week, new_period_number
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Schedule edit would create duplicate faculty availability coordinates.' USING ERRCODE = '23505';
  END IF;

  DROP TABLE IF EXISTS pg_temp._save_time_slots_activity_map;
  CREATE TEMP TABLE _save_time_slots_activity_map ON COMMIT DROP AS
  SELECT activity.id AS activity_id,
         activity.time_slot_id,
         activity.section_id,
         activity.day_of_week AS activity_day_of_week,
         slot.is_break,
         slot.day_of_week,
         desired.period_number AS new_period_number
    FROM public.section_activity_assignments AS activity
    LEFT JOIN public.time_slots AS slot ON slot.id = activity.time_slot_id AND slot.is_demo IS FALSE
    LEFT JOIN _save_time_slots_desired AS desired ON desired.slot_order = slot.slot_order
   WHERE activity.day_of_week = ANY(p_days);

  IF EXISTS (
    SELECT 1 FROM _save_time_slots_activity_map
     WHERE day_of_week IS NULL OR day_of_week IS DISTINCT FROM activity_day_of_week
        OR is_break IS DISTINCT FROM false
        OR new_period_number IS NULL
  ) THEN
    RAISE EXCEPTION 'Schedule edit would orphan or move a fixed section activity. Move/remove that activity first.' USING ERRCODE = '23503';
  END IF;

  -- Availability uniqueness is immediate, so delete only the affected rows
  -- after validating their one-to-one mapping and before changing periods.
  DELETE FROM public.faculty_availability AS availability
   WHERE availability.id IN (
     SELECT mapping.availability_id FROM _save_time_slots_availability_map AS mapping
   );

  UPDATE public.time_slots AS slot
     SET slot_order = desired.slot_order,
         period_number = desired.period_number,
         start_time = desired.start_time,
         end_time = desired.end_time,
         is_break = desired.is_break
    FROM _save_time_slots_desired AS desired
   WHERE slot.is_demo IS FALSE
     AND slot.day_of_week = ANY(p_days)
     AND slot.slot_order = desired.slot_order;

  INSERT INTO public.time_slots (day_of_week, slot_order, period_number, start_time, end_time, is_break, is_demo)
  SELECT day_value, desired.slot_order, desired.period_number, desired.start_time, desired.end_time, desired.is_break, false
    FROM unnest(p_days) AS days(day_value)
    CROSS JOIN _save_time_slots_desired AS desired
   WHERE NOT EXISTS (
     SELECT 1 FROM public.time_slots AS slot
      WHERE slot.is_demo IS FALSE
        AND slot.day_of_week = day_value
        AND slot.slot_order = desired.slot_order
   );

  UPDATE public.section_activity_assignments AS activity
     SET day_of_week = mapping.day_of_week,
         period_number = mapping.new_period_number,
         updated_at = now()
    FROM _save_time_slots_activity_map AS mapping
   WHERE activity.id = mapping.activity_id;

  INSERT INTO public.faculty_availability
    (id, faculty_id, day_of_week, period_number, is_available)
  SELECT availability_id, faculty_id, day_of_week, new_period_number, is_available
    FROM _save_time_slots_availability_map;

  IF EXISTS (
    SELECT 1
      FROM public.time_slots AS slot
     WHERE slot.is_demo IS FALSE
       AND slot.day_of_week = ANY(p_days)
       AND NOT EXISTS (
         SELECT 1 FROM _save_time_slots_desired AS desired WHERE desired.slot_order = slot.slot_order
       )
       AND EXISTS (
         SELECT 1 FROM public.section_activity_assignments AS activity
          WHERE activity.time_slot_id = slot.id
       )
  ) THEN
    RAISE EXCEPTION 'An obsolete schedule row is still referenced and cannot be removed safely.' USING ERRCODE = '23503';
  END IF;

  DELETE FROM public.time_slots AS slot
   WHERE slot.is_demo IS FALSE
     AND slot.day_of_week = ANY(p_days)
     AND NOT EXISTS (
       SELECT 1 FROM _save_time_slots_desired AS desired WHERE desired.slot_order = slot.slot_order
     );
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
BEGIN
  PERFORM pg_advisory_xact_lock(20261227, 1);
  SET CONSTRAINTS
    section_activity_assignments_section_day_period_uidx,
    time_slots_is_demo_day_period_key
  DEFERRED;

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
         a.period_number, a.is_available,
         s.id AS time_slot_id, d.period_number AS new_period_number
    FROM public.faculty_availability AS a
    LEFT JOIN public.time_slots AS s
      ON s.is_demo IS FALSE AND s.day_of_week = a.day_of_week
     AND s.is_break IS FALSE AND s.period_number = a.period_number
    LEFT JOIN _day_slots_desired AS d
      ON d.day_of_week = s.day_of_week AND d.slot_order = s.slot_order
   WHERE a.day_of_week = ANY(selected_days);
  IF EXISTS (SELECT 1 FROM _day_slots_availability_map
              WHERE time_slot_id IS NULL OR new_period_number IS NULL) THEN
    RAISE EXCEPTION 'Schedule edit would orphan or move a saved faculty availability row. Resolve availability for removed or break blocks first.' USING ERRCODE = '23503';
  END IF;
  IF EXISTS (
    SELECT 1 FROM _day_slots_availability_map
     GROUP BY faculty_id, day_of_week, new_period_number
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Schedule edit would create duplicate faculty availability coordinates.' USING ERRCODE = '23505';
  END IF;

  DROP TABLE IF EXISTS pg_temp._day_slots_activity_map;
  CREATE TEMP TABLE _day_slots_activity_map ON COMMIT DROP AS
  SELECT a.id AS activity_id, a.time_slot_id,
         a.day_of_week AS activity_day_of_week, s.day_of_week, s.is_break,
         d.period_number AS new_period_number
    FROM public.section_activity_assignments AS a
    LEFT JOIN public.time_slots AS s ON s.id = a.time_slot_id AND s.is_demo IS FALSE
    LEFT JOIN _day_slots_desired AS d ON d.day_of_week = s.day_of_week AND d.slot_order = s.slot_order
   WHERE a.day_of_week = ANY(selected_days);
  IF EXISTS (SELECT 1 FROM _day_slots_activity_map
              WHERE day_of_week IS NULL OR day_of_week IS DISTINCT FROM activity_day_of_week
                 OR is_break IS DISTINCT FROM false
                 OR new_period_number IS NULL) THEN
    RAISE EXCEPTION 'Schedule edit would orphan or move a fixed section activity. Move or remove that activity first.' USING ERRCODE = '23503';
  END IF;

  DELETE FROM public.faculty_availability AS availability
   WHERE availability.id IN (
     SELECT mapping.availability_id FROM _day_slots_availability_map AS mapping
   );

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

  UPDATE public.section_activity_assignments AS a
     SET day_of_week = m.day_of_week, period_number = m.new_period_number, updated_at = now()
    FROM _day_slots_activity_map AS m WHERE a.id = m.activity_id;

  INSERT INTO public.faculty_availability
    (id, faculty_id, day_of_week, period_number, is_available)
  SELECT availability_id, faculty_id, day_of_week, new_period_number, is_available
    FROM _day_slots_availability_map;

  IF EXISTS (
    SELECT 1 FROM public.time_slots AS s
     WHERE s.is_demo IS FALSE
       AND s.day_of_week = ANY(selected_days)
       AND NOT EXISTS (
         SELECT 1 FROM _day_slots_desired AS d WHERE d.day_of_week = s.day_of_week AND d.slot_order = s.slot_order
       )
       AND EXISTS (
         SELECT 1 FROM public.section_activity_assignments AS a
          WHERE a.time_slot_id = s.id
       )
  ) THEN
    RAISE EXCEPTION 'An obsolete schedule row is still referenced and cannot be removed safely.' USING ERRCODE = '23503';
  END IF;
  DELETE FROM public.time_slots AS s
   WHERE s.is_demo IS FALSE AND s.day_of_week = ANY(selected_days) AND NOT EXISTS (
     SELECT 1 FROM _day_slots_desired AS d WHERE d.day_of_week = s.day_of_week AND d.slot_order = s.slot_order
   );
END;
$$;

REVOKE ALL ON FUNCTION public.save_time_slots(smallint[], jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.save_time_slots(smallint[], jsonb) FROM anon;
GRANT EXECUTE ON FUNCTION public.save_time_slots(smallint[], jsonb) TO authenticated;
REVOKE ALL ON FUNCTION public.save_day_specific_time_slots(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.save_day_specific_time_slots(jsonb) FROM anon;
GRANT EXECUTE ON FUNCTION public.save_day_specific_time_slots(jsonb) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
