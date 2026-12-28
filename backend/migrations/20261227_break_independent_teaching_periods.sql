-- Give every schedule row a chronological slot_order while period_number is
-- reserved for teaching rows. Break rows keep their UUID, times, is_break and
-- is_demo values and receive a NULL period_number.
--
-- Availability has no time_slot_id, so this migration maps its old day/period
-- coordinate through the pre-migration regular time_slots row. Any orphaned,
-- ambiguous, or break-linked availability/activity aborts the whole transaction.
BEGIN;

LOCK TABLE public.time_slots IN ACCESS EXCLUSIVE MODE;
LOCK TABLE public.faculty_availability IN ACCESS EXCLUSIVE MODE;
LOCK TABLE public.section_activity_assignments IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'time_slots' AND column_name = 'is_demo'
  ) THEN
    RAISE EXCEPTION 'time_slots.is_demo is required; apply the time-slot isolation migration first.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.time_slots WHERE day_of_week IS NULL OR period_number IS NULL OR is_break IS NULL OR is_demo IS NULL) THEN
    RAISE EXCEPTION 'time_slots contains NULL legacy coordinates or flags; resolve these rows before renumbering.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.time_slots
     GROUP BY is_demo, day_of_week, period_number
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'time_slots has duplicate legacy demo/day/period coordinates; resolve duplicates before renumbering.';
  END IF;
END $$;

ALTER TABLE public.time_slots ADD COLUMN IF NOT EXISTS slot_order smallint;

CREATE TEMP TABLE _period_model_slot_map ON COMMIT DROP AS
WITH ordered AS (
  SELECT
    id,
    is_demo,
    day_of_week,
    period_number AS old_period_number,
    is_break,
    row_number() OVER (PARTITION BY is_demo, day_of_week ORDER BY period_number, id)::smallint AS new_slot_order,
    sum(CASE WHEN is_break IS FALSE THEN 1 ELSE 0 END)
      OVER (PARTITION BY is_demo, day_of_week ORDER BY period_number, id ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)::smallint AS teaching_period_number
  FROM public.time_slots
)
SELECT
  id,
  is_demo,
  day_of_week,
  old_period_number,
  new_slot_order,
  is_break,
  CASE WHEN is_break IS TRUE THEN NULL ELSE teaching_period_number END::smallint AS new_period_number
FROM ordered;

CREATE UNIQUE INDEX ON _period_model_slot_map (id);
CREATE UNIQUE INDEX ON _period_model_slot_map (is_demo, day_of_week, old_period_number);

-- Build complete maps before changing any coordinate. Both true and false
-- availability rows are preserved exactly; only their teaching-period number
-- is translated through the old regular slot.
CREATE TEMP TABLE _period_model_availability_map ON COMMIT DROP AS
SELECT availability.id, availability.day_of_week, availability.period_number AS old_period_number,
       slot_map.new_period_number
  FROM public.faculty_availability AS availability
  LEFT JOIN _period_model_slot_map AS slot_map
    ON slot_map.is_demo IS FALSE
   AND slot_map.day_of_week = availability.day_of_week
   AND slot_map.old_period_number = availability.period_number;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM _period_model_availability_map
     WHERE new_period_number IS NULL
  ) THEN
    RAISE EXCEPTION 'Faculty availability contains an orphaned row or a row for a break. Review these records before renumbering.';
  END IF;
  IF EXISTS (
    SELECT 1
      FROM _period_model_availability_map AS mapped
      JOIN public.faculty_availability AS availability ON availability.id = mapped.id
     GROUP BY availability.faculty_id, mapped.day_of_week, mapped.new_period_number
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Faculty availability would contain duplicate faculty/day/teaching-period keys after mapping.';
  END IF;
END $$;

CREATE TEMP TABLE _period_model_activity_map ON COMMIT DROP AS
SELECT activity.id, activity.time_slot_id, activity.day_of_week,
       activity.period_number AS old_period_number,
       slot_map.day_of_week AS slot_day,
       slot_map.old_period_number AS slot_old_period,
       slot_map.new_period_number
  FROM public.section_activity_assignments AS activity
  LEFT JOIN _period_model_slot_map AS slot_map
    ON slot_map.id = activity.time_slot_id
   AND slot_map.is_demo IS FALSE;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM _period_model_activity_map
     WHERE new_period_number IS NULL
        OR day_of_week IS DISTINCT FROM slot_day
        OR old_period_number IS DISTINCT FROM slot_old_period
  ) THEN
    RAISE EXCEPTION 'A fixed activity is orphaned, attached to a break/demo slot, or has stale copied coordinates. Resolve it before renumbering.';
  END IF;
END $$;

-- Move dependent coordinates in ascending old-period order. Renumbering only
-- moves teaching rows left into earlier break gaps, so each target coordinate
-- has been vacated before it is used. This keeps existing uniqueness rules in
-- place and avoids deleting/recreating availability or activity rows.
DO $$
DECLARE mapping record;
BEGIN
  FOR mapping IN
    SELECT day_of_week, old_period_number, new_period_number
      FROM _period_model_availability_map
     GROUP BY day_of_week, old_period_number, new_period_number
     ORDER BY day_of_week, old_period_number
  LOOP
    UPDATE public.faculty_availability
       SET period_number = mapping.new_period_number
     WHERE day_of_week = mapping.day_of_week
       AND period_number = mapping.old_period_number;
  END LOOP;

  FOR mapping IN
    SELECT time_slot_id, new_period_number
      FROM _period_model_activity_map
     ORDER BY slot_day, slot_old_period, id
  LOOP
    UPDATE public.section_activity_assignments
       SET period_number = mapping.new_period_number
     WHERE time_slot_id = mapping.time_slot_id;
  END LOOP;
END $$;

-- The old unique key includes break period numbers. Replace it with a unique
-- chronological key plus a teaching-only period key after coordinates change.
DROP INDEX IF EXISTS public.time_slots_is_demo_day_period_uidx;

UPDATE public.time_slots AS slot
   SET slot_order = mapping.new_slot_order,
       period_number = mapping.new_period_number
  FROM _period_model_slot_map AS mapping
 WHERE mapping.id = slot.id;

ALTER TABLE public.time_slots ALTER COLUMN slot_order SET NOT NULL;
ALTER TABLE public.time_slots ALTER COLUMN period_number DROP NOT NULL;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.time_slots
     WHERE (is_break IS TRUE AND period_number IS NOT NULL)
        OR (is_break IS FALSE AND (period_number IS NULL OR period_number < 1))
  ) THEN
    RAISE EXCEPTION 'Renumbered time_slots failed the teaching-period/break invariant.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.section_activity_assignments AS activity
    JOIN public.time_slots AS slot ON slot.id = activity.time_slot_id
    WHERE slot.is_break IS TRUE
       OR activity.day_of_week IS DISTINCT FROM slot.day_of_week
       OR activity.period_number IS DISTINCT FROM slot.period_number
  ) THEN
    RAISE EXCEPTION 'Fixed activity coordinates do not match their preserved time-slot UUIDs after renumbering.';
  END IF;
END $$;

ALTER TABLE public.time_slots
  ADD CONSTRAINT time_slots_teaching_period_number_check
  CHECK ((is_break IS TRUE AND period_number IS NULL)
      OR (is_break IS FALSE AND period_number > 0));

CREATE UNIQUE INDEX time_slots_is_demo_day_slot_order_uidx
  ON public.time_slots (is_demo, day_of_week, slot_order);
CREATE UNIQUE INDEX time_slots_is_demo_day_teaching_period_uidx
  ON public.time_slots (is_demo, day_of_week, period_number)
  WHERE is_break IS FALSE;

-- Schedule edits also need an atomic re-number because changing break
-- positions can move teaching numbers in both directions while unique indexes
-- are active. The function runs as the caller (SECURITY INVOKER), preserving
-- the existing time_slots, availability, and activity RLS checks.
CREATE OR REPLACE FUNCTION public.save_time_slots(p_days smallint[], p_periods jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  staged_max integer;
BEGIN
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
         availability.period_number AS old_period_number,
         slot.id AS time_slot_id,
         desired.period_number AS new_period_number
    FROM public.faculty_availability AS availability
    LEFT JOIN public.time_slots AS slot
      ON slot.is_demo IS FALSE
     AND slot.is_break IS FALSE
     AND slot.day_of_week = availability.day_of_week
     AND slot.period_number = availability.period_number
    LEFT JOIN _save_time_slots_desired AS desired
      ON desired.slot_order = slot.slot_order;

  IF EXISTS (
    SELECT 1 FROM _save_time_slots_availability_map
     WHERE time_slot_id IS NULL
        OR new_period_number IS NULL
        OR NOT (day_of_week = ANY(p_days))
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
         slot.is_break,
         slot.day_of_week,
         desired.period_number AS new_period_number
    FROM public.section_activity_assignments AS activity
    LEFT JOIN public.time_slots AS slot ON slot.id = activity.time_slot_id AND slot.is_demo IS FALSE
    LEFT JOIN _save_time_slots_desired AS desired ON desired.slot_order = slot.slot_order;

  IF EXISTS (
    SELECT 1 FROM _save_time_slots_activity_map
     WHERE day_of_week IS NULL OR is_break IS DISTINCT FROM false
        OR new_period_number IS NULL OR NOT (day_of_week = ANY(p_days))
  ) THEN
    RAISE EXCEPTION 'Schedule edit would orphan or move a fixed section activity. Move/remove that activity first.' USING ERRCODE = '23503';
  END IF;

  SELECT max(period_number) INTO staged_max FROM (
    SELECT period_number FROM public.time_slots WHERE is_demo IS FALSE AND is_break IS FALSE
    UNION ALL
    SELECT period_number FROM public.faculty_availability
    UNION ALL
    SELECT period_number FROM public.section_activity_assignments
  ) AS period_values;
  IF coalesce(staged_max, 0) > 31000 THEN
    RAISE EXCEPTION 'A period number is too large for safe transactional staging.' USING ERRCODE = '22003';
  END IF;

  -- Stage all existing teaching coordinates away from the destination range.
  UPDATE public.time_slots
     SET period_number = period_number + 1000
   WHERE is_demo IS FALSE AND is_break IS FALSE;
  UPDATE public.faculty_availability
     SET period_number = period_number + 1000;
  UPDATE public.section_activity_assignments
     SET period_number = period_number + 1000;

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

  UPDATE public.faculty_availability AS availability
     SET period_number = mapping.new_period_number
    FROM _save_time_slots_availability_map AS mapping
   WHERE availability.id = mapping.availability_id;

  UPDATE public.section_activity_assignments AS activity
     SET day_of_week = mapping.day_of_week,
         period_number = mapping.new_period_number,
         updated_at = now()
    FROM _save_time_slots_activity_map AS mapping
   WHERE activity.id = mapping.activity_id;

  IF EXISTS (
    SELECT 1
      FROM public.time_slots AS slot
     WHERE slot.is_demo IS FALSE
       AND (NOT (slot.day_of_week = ANY(p_days)) OR NOT EXISTS (
         SELECT 1 FROM _save_time_slots_desired AS desired WHERE desired.slot_order = slot.slot_order
       ))
       AND (EXISTS (SELECT 1 FROM public.faculty_availability AS availability WHERE availability.day_of_week = slot.day_of_week AND availability.period_number = slot.period_number)
         OR EXISTS (SELECT 1 FROM public.section_activity_assignments AS activity WHERE activity.time_slot_id = slot.id))
  ) THEN
    RAISE EXCEPTION 'An obsolete schedule row is still referenced and cannot be removed safely.' USING ERRCODE = '23503';
  END IF;

  DELETE FROM public.time_slots AS slot
   WHERE slot.is_demo IS FALSE
     AND (NOT (slot.day_of_week = ANY(p_days)) OR NOT EXISTS (
       SELECT 1 FROM _save_time_slots_desired AS desired WHERE desired.slot_order = slot.slot_order
     ));
END;
$$;

REVOKE ALL ON FUNCTION public.save_time_slots(smallint[], jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.save_time_slots(smallint[], jsonb) TO authenticated;

COMMENT ON COLUMN public.time_slots.slot_order IS
  'Chronological position among all teaching and break rows for a day and demo mode.';
COMMENT ON COLUMN public.time_slots.period_number IS
  'Sequential teaching-period number; NULL for break rows.';

-- RLS policies, grants, row IDs, start/end times, break durations, and demo
-- flags are deliberately untouched by this migration.
NOTIFY pgrst, 'reload schema';
COMMIT;
