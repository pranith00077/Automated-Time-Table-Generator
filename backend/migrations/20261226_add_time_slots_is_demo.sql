-- Required to keep demo periods isolated from the existing global schedule.
-- Existing rows are preserved and receive is_demo = false through the default.
ALTER TABLE public.time_slots
  ADD COLUMN IF NOT EXISTS is_demo boolean NOT NULL DEFAULT false;

-- Replace only an exact uniqueness rule on (day_of_week, period_number).
-- This keeps uniqueness inside each schedule while allowing a regular slot
-- and its demo counterpart to use the same day/period key.
DO $$
DECLARE
  constraint_row record;
  index_row record;
BEGIN
  FOR constraint_row IN
    SELECT c.conname
    FROM pg_constraint AS c
    WHERE c.conrelid = 'public.time_slots'::regclass
      AND c.contype = 'u'
      AND ARRAY(
        SELECT a.attname::text
        FROM unnest(c.conkey) AS key_column(attnum)
        JOIN pg_attribute AS a
          ON a.attrelid = c.conrelid AND a.attnum = key_column.attnum
        ORDER BY a.attname
      ) = ARRAY['day_of_week', 'period_number']::text[]
  LOOP
    EXECUTE format('ALTER TABLE public.time_slots DROP CONSTRAINT %I', constraint_row.conname);
  END LOOP;

  FOR index_row IN
    SELECT i.indexrelid::regclass AS index_name
    FROM pg_index AS i
    JOIN pg_class AS table_class ON table_class.oid = i.indrelid
    JOIN pg_namespace AS table_schema ON table_schema.oid = table_class.relnamespace
    WHERE table_schema.nspname = 'public'
      AND table_class.relname = 'time_slots'
      AND i.indisunique
      AND NOT i.indisprimary
      AND i.indnkeyatts = 2
      AND NOT EXISTS (SELECT 1 FROM pg_constraint AS c WHERE c.conindid = i.indexrelid)
      AND ARRAY(
        SELECT a.attname::text
        FROM unnest(i.indkey::smallint[]) WITH ORDINALITY AS key_column(attnum, position)
        JOIN pg_attribute AS a
          ON a.attrelid = i.indrelid AND a.attnum = key_column.attnum
        WHERE key_column.position <= i.indnkeyatts
        ORDER BY a.attname
      ) = ARRAY['day_of_week', 'period_number']::text[]
  LOOP
    EXECUTE format('DROP INDEX %s', index_row.index_name);
  END LOOP;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS time_slots_is_demo_day_period_uidx
  ON public.time_slots (is_demo, day_of_week, period_number);

COMMENT ON COLUMN public.time_slots.is_demo IS
  'Separates explicitly labelled demo schedule periods from regular global periods.';
