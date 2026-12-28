-- A class section belongs to one academic year, so its fixed theory room is
-- stored directly on that section. Existing sections remain unassigned.
ALTER TABLE public.class_sections
  ADD COLUMN IF NOT EXISTS fixed_classroom_id uuid;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.class_sections'::regclass
      AND conname = 'class_sections_fixed_classroom_id_fkey'
  ) THEN
    ALTER TABLE public.class_sections
      ADD CONSTRAINT class_sections_fixed_classroom_id_fkey
      FOREIGN KEY (fixed_classroom_id)
      REFERENCES public.classrooms (id)
      ON UPDATE CASCADE
      ON DELETE RESTRICT;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS class_sections_fixed_classroom_id_idx
  ON public.class_sections (fixed_classroom_id)
  WHERE fixed_classroom_id IS NOT NULL;

COMMENT ON COLUMN public.class_sections.fixed_classroom_id IS
  'Administrator-assigned theory classroom for this section and academic year.';
