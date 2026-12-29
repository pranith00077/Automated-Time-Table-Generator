-- Give each branch an independent schedule. Existing global schedule rows are
-- retained as templates; branch copies receive new IDs and fixed activities
-- are moved to the corresponding branch copy in the same transaction.
BEGIN;

LOCK TABLE public.time_slots IN ACCESS EXCLUSIVE MODE;
LOCK TABLE public.section_activity_assignments IN ACCESS EXCLUSIVE MODE;

ALTER TABLE public.time_slots
  ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES public.branches(id) ON DELETE CASCADE;

-- Validate the complete legacy template before changing its uniqueness rules.
-- Every configured regular day must contain exactly teaching periods 1..7;
-- breaks must never carry a teaching period number.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.time_slots
     WHERE branch_id IS NULL AND is_demo IS FALSE
  ) THEN
    RAISE EXCEPTION 'No existing regular global schedule is available to copy into branches.';
  END IF;
  IF EXISTS (
    SELECT 1
      FROM public.time_slots
     WHERE branch_id IS NULL AND is_demo IS FALSE
       AND (is_break IS NULL
         OR (is_break IS TRUE AND period_number IS NOT NULL)
         OR (is_break IS FALSE AND (period_number IS NULL OR period_number < 1 OR period_number > 7)))
  ) THEN
    RAISE EXCEPTION 'The existing global schedule contains an invalid break flag or teaching-period coordinate.';
  END IF;
  IF EXISTS (
    SELECT day_of_week
      FROM public.time_slots
     WHERE branch_id IS NULL AND is_demo IS FALSE
     GROUP BY day_of_week
    HAVING count(*) FILTER (WHERE is_break IS FALSE) <> 7
        OR count(DISTINCT period_number) FILTER (WHERE is_break IS FALSE) <> 7
        OR min(period_number) FILTER (WHERE is_break IS FALSE) <> 1
        OR max(period_number) FILTER (WHERE is_break IS FALSE) <> 7
  ) THEN
    RAISE EXCEPTION 'Every configured global schedule day must contain each teaching period from 1 through 7 exactly once.';
  END IF;
END $$;

-- Release the old global coordinate arbiters before inserting branch copies.
-- The table lock and transaction keep these changes invisible until the new
-- branch-aware arbiters are installed below.
ALTER TABLE public.time_slots DROP CONSTRAINT IF EXISTS time_slots_is_demo_day_period_key;
DROP INDEX IF EXISTS public.time_slots_is_demo_day_period_uidx;
DROP INDEX IF EXISTS public.time_slots_is_demo_day_slot_order_uidx;
DROP INDEX IF EXISTS public.time_slots_is_demo_day_teaching_period_uidx;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.time_slots WHERE branch_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Branch-specific time_slots already exist. Review the schedule state before applying this migration.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.branches WHERE upper(code) IN ('CSE', '05') OR upper(name) = 'CSE') THEN
    RAISE EXCEPTION 'The CSE branch was not found by code or name.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.branches WHERE upper(code) IN ('ME', 'MECH', 'MECHANICAL') OR upper(name) LIKE '%MECHANICAL%') THEN
    RAISE EXCEPTION 'The Mechanical branch was not found by code or name.';
  END IF;
END $$;

-- Each branch gets a copy of each day. CSE ends at teaching period six and
-- Mechanical at teaching period seven. Other branches inherit the full
-- existing template. Break rows are included only before the selected cutoff.
CREATE TEMP TABLE _branch_slot_copy ON COMMIT DROP AS
WITH branch_limits AS (
  SELECT id AS branch_id,
         CASE
           WHEN upper(code) IN ('CSE', '05') OR upper(name) = 'CSE' THEN 6
           WHEN upper(code) IN ('ME', 'MECH', 'MECHANICAL') OR upper(name) LIKE '%MECHANICAL%' THEN 7
           ELSE NULL
         END AS teaching_limit
    FROM public.branches
), source_rows AS (
  SELECT slot.*,
         max(slot.slot_order) FILTER (WHERE slot.is_break IS FALSE)
           OVER (PARTITION BY slot.day_of_week) AS final_teaching_order
    FROM public.time_slots AS slot
   WHERE slot.branch_id IS NULL AND slot.is_demo IS FALSE
), cutoff AS (
  SELECT branch.branch_id, source.day_of_week,
         CASE WHEN branch.teaching_limit IS NULL THEN max(source.slot_order)
              ELSE max(source.slot_order) FILTER (
                WHERE source.is_break IS FALSE
                  AND source.period_number = branch.teaching_limit
              )
          END AS final_slot_order,
         branch.teaching_limit
    FROM branch_limits AS branch
    CROSS JOIN source_rows AS source
   GROUP BY branch.branch_id, source.day_of_week, branch.teaching_limit
)
SELECT gen_random_uuid() AS new_id,
       branch.branch_id,
       source.id AS old_id,
       source.day_of_week,
       source.slot_order,
       source.period_number,
       source.start_time,
       source.end_time,
       source.is_break,
       source.is_enabled,
       source.is_demo
  FROM cutoff AS branch
  JOIN source_rows AS source ON source.day_of_week = branch.day_of_week
 WHERE source.slot_order <= branch.final_slot_order;

DO $$
BEGIN
  IF EXISTS (
    SELECT branch.branch_id
      FROM (
        SELECT id AS branch_id,
               CASE
                 WHEN upper(code) IN ('CSE', '05') OR upper(name) = 'CSE' THEN 6
                 WHEN upper(code) IN ('ME', 'MECH', 'MECHANICAL') OR upper(name) LIKE '%MECHANICAL%' THEN 7
               END AS required_period_count
          FROM public.branches
         WHERE upper(code) IN ('CSE', '05') OR upper(name) = 'CSE'
            OR upper(code) IN ('ME', 'MECH', 'MECHANICAL') OR upper(name) LIKE '%MECHANICAL%'
      ) AS branch
      CROSS JOIN (SELECT DISTINCT day_of_week FROM public.time_slots WHERE branch_id IS NULL AND is_demo IS FALSE) AS days
      LEFT JOIN _branch_slot_copy AS copied
        ON copied.branch_id = branch.branch_id AND copied.day_of_week = days.day_of_week
     GROUP BY branch.branch_id, days.day_of_week, branch.required_period_count
    HAVING count(*) FILTER (WHERE copied.is_break IS FALSE) <> branch.required_period_count
        OR count(DISTINCT copied.period_number) FILTER (WHERE copied.is_break IS FALSE) <> branch.required_period_count
        OR min(copied.period_number) FILTER (WHERE copied.is_break IS FALSE) <> 1
        OR max(copied.period_number) FILTER (WHERE copied.is_break IS FALSE) <> branch.required_period_count
  ) THEN
    RAISE EXCEPTION 'A branch schedule cutoff did not produce its exact sequential teaching-period range.';
  END IF;
  IF EXISTS (
    SELECT 1
      FROM public.branches AS branch
      CROSS JOIN (SELECT DISTINCT day_of_week FROM public.time_slots WHERE branch_id IS NULL AND is_demo IS FALSE) AS days
     WHERE (upper(branch.code) IN ('CSE', '05') OR upper(branch.name) = 'CSE')
       AND (SELECT count(*) FROM public.time_slots AS slot
             WHERE slot.branch_id IS NULL AND slot.is_demo IS FALSE
               AND slot.day_of_week = days.day_of_week AND slot.is_break IS FALSE) < 6
  ) OR EXISTS (
    SELECT 1
      FROM public.branches AS branch
      CROSS JOIN (SELECT DISTINCT day_of_week FROM public.time_slots WHERE branch_id IS NULL AND is_demo IS FALSE) AS days
     WHERE (upper(branch.code) IN ('ME', 'MECH', 'MECHANICAL') OR upper(branch.name) LIKE '%MECHANICAL%')
       AND (SELECT count(*) FROM public.time_slots AS slot
             WHERE slot.branch_id IS NULL AND slot.is_demo IS FALSE
               AND slot.day_of_week = days.day_of_week AND slot.is_break IS FALSE) < 7
  ) THEN
    RAISE EXCEPTION 'The existing schedule does not contain the required CSE six-period and Mechanical seven-period day templates.';
  END IF;
END $$;

INSERT INTO public.time_slots
  (id, branch_id, day_of_week, slot_order, period_number, start_time, end_time, is_break, is_enabled, is_demo)
SELECT new_id, branch_id, day_of_week, slot_order, period_number, start_time, end_time, is_break, is_enabled, is_demo
  FROM _branch_slot_copy;

-- Keep assignment row IDs and copied coordinates while changing only the slot
-- FK to the branch-owned copy. An activity outside the configured branch copy
-- aborts instead of being dropped or silently shifted.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM public.section_activity_assignments AS activity
      JOIN public.class_sections AS section ON section.id = activity.section_id
      JOIN public.time_slots AS slot ON slot.id = activity.time_slot_id
     WHERE slot.branch_id IS NULL AND slot.is_demo IS FALSE
       AND NOT EXISTS (
         SELECT 1 FROM _branch_slot_copy AS copied
          WHERE copied.branch_id = section.branch_id AND copied.old_id = slot.id
       )
  ) THEN
    RAISE EXCEPTION 'A fixed section activity references a period excluded from its branch schedule. Resolve the activity before migration; no rows were changed.';
  END IF;
END $$;

UPDATE public.section_activity_assignments AS activity
   SET time_slot_id = copied.new_id,
       day_of_week = copied.day_of_week,
       period_number = copied.period_number
  FROM public.class_sections AS section,
       public.time_slots AS old_slot,
       _branch_slot_copy AS copied
 WHERE section.id = activity.section_id
   AND old_slot.id = activity.time_slot_id
   AND copied.old_id = old_slot.id
   AND copied.branch_id = section.branch_id
   AND old_slot.branch_id IS NULL
   AND old_slot.is_demo IS FALSE;

-- Replace global uniqueness with branch-aware uniqueness. Period uniqueness is
-- deferrable for the existing activity/time-slot transaction behavior.
ALTER TABLE public.time_slots
  ADD CONSTRAINT time_slots_is_demo_day_period_key
  UNIQUE (branch_id, is_demo, day_of_week, period_number) DEFERRABLE INITIALLY IMMEDIATE;
CREATE UNIQUE INDEX time_slots_branch_demo_day_slot_order_uidx
  ON public.time_slots (branch_id, is_demo, day_of_week, slot_order);
-- UNIQUE constraints treat NULL branch IDs as distinct. Keep the retained
-- global template rows protected by their own partial uniqueness arbiters.
CREATE UNIQUE INDEX time_slots_global_demo_day_period_uidx
  ON public.time_slots (is_demo, day_of_week, period_number)
  WHERE branch_id IS NULL;
CREATE UNIQUE INDEX time_slots_global_demo_day_slot_order_uidx
  ON public.time_slots (is_demo, day_of_week, slot_order)
  WHERE branch_id IS NULL;

CREATE OR REPLACE FUNCTION public.save_day_specific_time_slots(p_branch_id uuid, p_day_periods jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  selected_days smallint[];
  required_period_count smallint;
BEGIN
  PERFORM pg_advisory_xact_lock(20261227, 1);
  SET CONSTRAINTS section_activity_assignments_section_day_period_uidx, time_slots_is_demo_day_period_key DEFERRED;
  IF p_branch_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.branches WHERE id = p_branch_id) THEN
    RAISE EXCEPTION 'Select an existing branch before saving its schedule.' USING ERRCODE = '22023';
  END IF;
  IF p_day_periods IS NULL OR jsonb_typeof(p_day_periods) IS DISTINCT FROM 'array' OR jsonb_array_length(p_day_periods) = 0 THEN
    RAISE EXCEPTION 'At least one day-specific schedule block is required.' USING ERRCODE = '22023';
  END IF;

  DROP TABLE IF EXISTS pg_temp._branch_day_slots_desired;
  CREATE TEMP TABLE _branch_day_slots_desired ON COMMIT DROP AS
  WITH raw AS (
    SELECT (item.value->>'day_of_week')::smallint AS day_of_week,
           (item.value->>'slot_order')::smallint AS slot_order,
           NULLIF(item.value->>'period_number', '')::smallint AS supplied_period_number,
           (item.value->>'start_time')::time AS start_time,
           (item.value->>'end_time')::time AS end_time,
           (item.value->>'is_break')::boolean AS is_break,
           coalesce((item.value->>'is_enabled')::boolean, true) AS is_enabled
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
         CASE WHEN is_break THEN NULL ELSE expected_period_number END AS period_number, is_enabled
    FROM numbered
   WHERE day_of_week BETWEEN 1 AND 6
     AND slot_order = expected_slot_order
     AND is_break IS NOT NULL
     AND start_time IS NOT NULL AND end_time IS NOT NULL AND end_time > start_time
     AND (is_break OR is_enabled)
     AND (NOT is_enabled OR previous_enabled_end IS NULL OR start_time >= previous_enabled_end)
     AND supplied_period_number IS NOT DISTINCT FROM CASE WHEN is_break THEN NULL ELSE expected_period_number END;

  IF (SELECT count(*) FROM _branch_day_slots_desired) <> jsonb_array_length(p_day_periods) THEN
    RAISE EXCEPTION 'Day schedules need sequential slot orders and teaching periods, valid times, and no overlap between enabled slots.' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM _branch_day_slots_desired WHERE NOT is_break AND NOT is_enabled) THEN
    RAISE EXCEPTION 'Teaching periods cannot be disabled.' USING ERRCODE = '22023';
  END IF;
  SELECT array_agg(DISTINCT day_of_week ORDER BY day_of_week) INTO selected_days FROM _branch_day_slots_desired;
  SELECT CASE
           WHEN upper(code) IN ('CSE', '05') OR upper(name) = 'CSE' THEN 6
           WHEN upper(code) IN ('ME', 'MECH', 'MECHANICAL') OR upper(name) LIKE '%MECHANICAL%' THEN 7
           ELSE NULL
         END
    INTO required_period_count
    FROM public.branches WHERE id = p_branch_id;
  IF required_period_count IS NOT NULL AND EXISTS (
    SELECT 1 FROM _branch_day_slots_desired
     GROUP BY day_of_week
    HAVING count(*) FILTER (WHERE is_break IS FALSE) <> required_period_count
  ) THEN
    RAISE EXCEPTION 'This branch requires % teaching periods on every selected day; break blocks do not count.', required_period_count USING ERRCODE = '22023';
  END IF;

  DROP TABLE IF EXISTS pg_temp._branch_day_activity_map;
  CREATE TEMP TABLE _branch_day_activity_map ON COMMIT DROP AS
  SELECT activity.id AS activity_id, activity.time_slot_id,
         activity.day_of_week AS activity_day_of_week,
         slot.day_of_week, slot.is_break, desired.period_number AS new_period_number
    FROM public.section_activity_assignments AS activity
    JOIN public.class_sections AS section ON section.id = activity.section_id AND section.branch_id = p_branch_id
    LEFT JOIN public.time_slots AS slot ON slot.id = activity.time_slot_id AND slot.branch_id = p_branch_id AND slot.is_demo IS FALSE
    LEFT JOIN _branch_day_slots_desired AS desired ON desired.day_of_week = slot.day_of_week AND desired.slot_order = slot.slot_order
   WHERE activity.day_of_week = ANY(selected_days);
  IF EXISTS (SELECT 1 FROM _branch_day_activity_map
              WHERE day_of_week IS NULL OR day_of_week IS DISTINCT FROM activity_day_of_week
                 OR is_break IS DISTINCT FROM false OR new_period_number IS NULL) THEN
    RAISE EXCEPTION 'Schedule edit would orphan or move a fixed section activity. Move or remove that activity first.' USING ERRCODE = '23503';
  END IF;

  UPDATE public.time_slots AS slot
     SET slot_order = desired.slot_order, period_number = desired.period_number,
         start_time = desired.start_time, end_time = desired.end_time,
         is_break = desired.is_break, is_enabled = desired.is_enabled
    FROM _branch_day_slots_desired AS desired
   WHERE slot.branch_id = p_branch_id AND slot.is_demo IS FALSE
     AND slot.day_of_week = desired.day_of_week AND slot.slot_order = desired.slot_order;
  INSERT INTO public.time_slots (branch_id, day_of_week, slot_order, period_number, start_time, end_time, is_break, is_enabled, is_demo)
  SELECT p_branch_id, desired.day_of_week, desired.slot_order, desired.period_number, desired.start_time, desired.end_time, desired.is_break, desired.is_enabled, false
    FROM _branch_day_slots_desired AS desired
   WHERE NOT EXISTS (SELECT 1 FROM public.time_slots AS slot
                      WHERE slot.branch_id = p_branch_id AND slot.is_demo IS FALSE
                        AND slot.day_of_week = desired.day_of_week AND slot.slot_order = desired.slot_order);
  UPDATE public.section_activity_assignments AS activity
     SET day_of_week = mapping.day_of_week, period_number = mapping.new_period_number, updated_at = now()
    FROM _branch_day_activity_map AS mapping WHERE activity.id = mapping.activity_id;

  IF EXISTS (
    SELECT 1 FROM public.time_slots AS slot
     WHERE slot.branch_id = p_branch_id AND slot.is_demo IS FALSE AND slot.day_of_week = ANY(selected_days)
       AND NOT EXISTS (SELECT 1 FROM _branch_day_slots_desired AS desired
                        WHERE desired.day_of_week = slot.day_of_week AND desired.slot_order = slot.slot_order)
       AND EXISTS (SELECT 1 FROM public.section_activity_assignments AS activity WHERE activity.time_slot_id = slot.id)
  ) THEN
    RAISE EXCEPTION 'An obsolete schedule row is still referenced and cannot be removed safely.' USING ERRCODE = '23503';
  END IF;
  DELETE FROM public.time_slots AS slot
   WHERE slot.branch_id = p_branch_id AND slot.is_demo IS FALSE AND slot.day_of_week = ANY(selected_days)
     AND NOT EXISTS (SELECT 1 FROM _branch_day_slots_desired AS desired
                      WHERE desired.day_of_week = slot.day_of_week AND desired.slot_order = slot.slot_order);
END;
$$;

CREATE OR REPLACE FUNCTION public.save_time_slots(p_branch_id uuid, p_days smallint[], p_periods jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  day_periods jsonb;
BEGIN
  IF p_days IS NULL OR cardinality(p_days) = 0
     OR EXISTS (SELECT 1 FROM unnest(p_days) AS days(day_value) WHERE day_value < 1 OR day_value > 6)
     OR cardinality(p_days) <> (SELECT count(DISTINCT day_value) FROM unnest(p_days) AS days(day_value)) THEN
    RAISE EXCEPTION 'Select unique working days from Monday through Saturday.' USING ERRCODE = '22023';
  END IF;
  IF p_periods IS NULL OR jsonb_typeof(p_periods) IS DISTINCT FROM 'array' OR jsonb_array_length(p_periods) = 0 THEN
    RAISE EXCEPTION 'At least one configured schedule block is required.' USING ERRCODE = '22023';
  END IF;
  SELECT jsonb_agg(jsonb_set(item.value, '{day_of_week}', to_jsonb(day_value), true))
    INTO day_periods
    FROM unnest(p_days) AS days(day_value)
    CROSS JOIN jsonb_array_elements(p_periods) AS item(value);
  PERFORM public.save_day_specific_time_slots(p_branch_id, day_periods);
END;
$$;

-- Remove unscoped write entry points so legacy callers cannot overwrite every
-- branch. The frontend now supplies the selected branch explicitly.
DROP FUNCTION IF EXISTS public.save_time_slots(smallint[], jsonb);
DROP FUNCTION IF EXISTS public.save_day_specific_time_slots(jsonb);
REVOKE ALL ON FUNCTION public.save_time_slots(uuid, smallint[], jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.save_time_slots(uuid, smallint[], jsonb) FROM anon;
GRANT EXECUTE ON FUNCTION public.save_time_slots(uuid, smallint[], jsonb) TO authenticated;
REVOKE ALL ON FUNCTION public.save_day_specific_time_slots(uuid, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.save_day_specific_time_slots(uuid, jsonb) FROM anon;
GRANT EXECUTE ON FUNCTION public.save_day_specific_time_slots(uuid, jsonb) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
