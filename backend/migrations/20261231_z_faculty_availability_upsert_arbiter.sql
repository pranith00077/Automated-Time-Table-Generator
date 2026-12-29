-- Supabase/PostgREST availability upserts use
-- ON CONFLICT (faculty_id, day_of_week, period_number). PostgreSQL cannot use
-- a DEFERRABLE unique constraint as an ON CONFLICT arbiter. Replace only the
-- confirmed faculty availability key constraint with the same immediate key.
BEGIN;

LOCK TABLE public.faculty_availability IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
  expected_columns smallint[];
  current_columns smallint[];
  current_is_unique boolean;
  current_is_deferrable boolean;
BEGIN
  SELECT ARRAY[
    (SELECT attnum FROM pg_attribute WHERE attrelid = 'public.faculty_availability'::regclass AND attname = 'faculty_id' AND NOT attisdropped),
    (SELECT attnum FROM pg_attribute WHERE attrelid = 'public.faculty_availability'::regclass AND attname = 'day_of_week' AND NOT attisdropped),
    (SELECT attnum FROM pg_attribute WHERE attrelid = 'public.faculty_availability'::regclass AND attname = 'period_number' AND NOT attisdropped)
  ]::smallint[]
  INTO expected_columns;

  SELECT constraint_row.conkey, constraint_row.contype = 'u', constraint_row.condeferrable
    INTO current_columns, current_is_unique, current_is_deferrable
    FROM pg_constraint AS constraint_row
   WHERE constraint_row.conrelid = 'public.faculty_availability'::regclass
     AND constraint_row.conname = 'faculty_availability_faculty_id_day_of_week_period_number_key';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Expected faculty availability unique constraint was not found; no changes were made.';
  END IF;
  IF expected_columns IS NULL OR array_position(expected_columns, NULL) IS NOT NULL
     OR NOT current_is_unique OR current_columns IS DISTINCT FROM expected_columns THEN
    RAISE EXCEPTION 'Faculty availability constraint does not match UNIQUE (faculty_id, day_of_week, period_number); no changes were made.';
  END IF;
  IF NOT current_is_deferrable THEN
    RAISE EXCEPTION 'Faculty availability constraint is already NOT DEFERRABLE; no changes were made.';
  END IF;
END;
$$;

ALTER TABLE public.faculty_availability
  DROP CONSTRAINT faculty_availability_faculty_id_day_of_week_period_number_key;

ALTER TABLE public.faculty_availability
  ADD CONSTRAINT faculty_availability_faculty_id_day_of_week_period_number_key
  UNIQUE (faculty_id, day_of_week, period_number) NOT DEFERRABLE;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint AS constraint_row
     WHERE constraint_row.conrelid = 'public.faculty_availability'::regclass
       AND constraint_row.conname = 'faculty_availability_faculty_id_day_of_week_period_number_key'
       AND constraint_row.contype = 'u'
       AND NOT constraint_row.condeferrable
  ) THEN
    RAISE EXCEPTION 'Faculty availability unique constraint verification failed; transaction will be rolled back.';
  END IF;
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
