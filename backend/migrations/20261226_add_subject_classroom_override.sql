-- Subjects may override a section's default classroom. NULL inherits the
-- section's fixed classroom; existing subject records remain unchanged.
ALTER TABLE public.subjects
  ADD COLUMN IF NOT EXISTS classroom_id uuid;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.subjects'::regclass
      AND conname = 'subjects_classroom_id_fkey'
  ) THEN
    ALTER TABLE public.subjects
      ADD CONSTRAINT subjects_classroom_id_fkey
      FOREIGN KEY (classroom_id)
      REFERENCES public.classrooms (id)
      ON UPDATE CASCADE
      ON DELETE RESTRICT;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS subjects_classroom_id_idx
  ON public.subjects (classroom_id)
  WHERE classroom_id IS NOT NULL;

COMMENT ON COLUMN public.subjects.classroom_id IS
  'Optional room override for this subject; NULL inherits the section fixed classroom.';
