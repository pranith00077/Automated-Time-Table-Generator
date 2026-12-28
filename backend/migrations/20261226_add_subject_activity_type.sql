-- Existing rows are normal academic subjects. Special activities are
-- explicitly marked and do not need a faculty assignment.
ALTER TABLE public.subjects
  ADD COLUMN IF NOT EXISTS activity_type text NOT NULL DEFAULT 'normal';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.subjects'::regclass
      AND conname = 'subjects_activity_type_check'
  ) THEN
    ALTER TABLE public.subjects
      ADD CONSTRAINT subjects_activity_type_check
      CHECK (activity_type IN ('normal', 'library', 'no_class'));
  END IF;
END $$;

COMMENT ON COLUMN public.subjects.activity_type IS
  'normal requires eligible faculty; library and no_class are faculty-free section activities.';
