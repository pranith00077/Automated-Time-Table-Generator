-- Fixed section activities use a configured regular time slot and belong to a
-- class section. No existing academic rows or unrelated tables are changed.
CREATE TABLE IF NOT EXISTS public.section_activity_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  section_id uuid NOT NULL,
  time_slot_id uuid NOT NULL,
  day_of_week smallint NOT NULL,
  period_number smallint NOT NULL,
  activity_type text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT section_activity_assignments_activity_type_check
    CHECK (activity_type IN ('library', 'no_class')),
  CONSTRAINT section_activity_assignments_day_check
    CHECK (day_of_week BETWEEN 1 AND 6),
  CONSTRAINT section_activity_assignments_period_check
    CHECK (period_number > 0),
  CONSTRAINT section_activity_assignments_section_slot_key
    UNIQUE (section_id, time_slot_id)
);

-- Upgrade the earlier proposed shape in place if it was created elsewhere.
ALTER TABLE public.section_activity_assignments
  ADD COLUMN IF NOT EXISTS day_of_week smallint,
  ADD COLUMN IF NOT EXISTS period_number smallint;

UPDATE public.section_activity_assignments AS assignment
SET day_of_week = slot.day_of_week,
    period_number = slot.period_number
FROM public.time_slots AS slot
WHERE slot.id = assignment.time_slot_id
  AND (assignment.day_of_week IS NULL OR assignment.period_number IS NULL);

ALTER TABLE public.section_activity_assignments
  ALTER COLUMN day_of_week SET NOT NULL,
  ALTER COLUMN period_number SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.section_activity_assignments'::regclass
      AND conname = 'section_activity_assignments_section_id_fkey'
  ) THEN
    ALTER TABLE public.section_activity_assignments
      ADD CONSTRAINT section_activity_assignments_section_id_fkey
      FOREIGN KEY (section_id) REFERENCES public.class_sections (id)
      ON UPDATE CASCADE ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.section_activity_assignments'::regclass
      AND conname = 'section_activity_assignments_time_slot_id_fkey'
  ) THEN
    ALTER TABLE public.section_activity_assignments
      ADD CONSTRAINT section_activity_assignments_time_slot_id_fkey
      FOREIGN KEY (time_slot_id) REFERENCES public.time_slots (id)
      ON UPDATE CASCADE ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.section_activity_assignments'::regclass
      AND conname = 'section_activity_assignments_activity_type_check'
  ) THEN
    ALTER TABLE public.section_activity_assignments
      ADD CONSTRAINT section_activity_assignments_activity_type_check
      CHECK (activity_type IN ('library', 'no_class'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.section_activity_assignments'::regclass
      AND conname = 'section_activity_assignments_day_check'
  ) THEN
    ALTER TABLE public.section_activity_assignments
      ADD CONSTRAINT section_activity_assignments_day_check
      CHECK (day_of_week BETWEEN 1 AND 6);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.section_activity_assignments'::regclass
      AND conname = 'section_activity_assignments_period_check'
  ) THEN
    ALTER TABLE public.section_activity_assignments
      ADD CONSTRAINT section_activity_assignments_period_check
      CHECK (period_number > 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.section_activity_assignments'::regclass
      AND conname = 'section_activity_assignments_section_slot_key'
  ) THEN
    ALTER TABLE public.section_activity_assignments
      ADD CONSTRAINT section_activity_assignments_section_slot_key
      UNIQUE (section_id, time_slot_id);
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS section_activity_assignments_section_day_period_uidx
  ON public.section_activity_assignments (section_id, day_of_week, period_number);

CREATE INDEX IF NOT EXISTS section_activity_assignments_time_slot_idx
  ON public.section_activity_assignments (time_slot_id);

ALTER TABLE public.section_activity_assignments ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'section_activity_assignments'
      AND policyname = 'Admins can read section activity assignments'
  ) THEN
    CREATE POLICY "Admins can read section activity assignments"
      ON public.section_activity_assignments FOR SELECT TO authenticated
      USING (EXISTS (
        SELECT 1 FROM public.admin_users AS admin
        WHERE admin.user_id = auth.uid()
      ));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'section_activity_assignments'
      AND policyname = 'Admins can add section activity assignments'
  ) THEN
    CREATE POLICY "Admins can add section activity assignments"
      ON public.section_activity_assignments FOR INSERT TO authenticated
      WITH CHECK (EXISTS (
        SELECT 1 FROM public.admin_users AS admin
        WHERE admin.user_id = auth.uid()
      ));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'section_activity_assignments'
      AND policyname = 'Admins can update section activity assignments'
  ) THEN
    CREATE POLICY "Admins can update section activity assignments"
      ON public.section_activity_assignments FOR UPDATE TO authenticated
      USING (EXISTS (
        SELECT 1 FROM public.admin_users AS admin
        WHERE admin.user_id = auth.uid()
      ))
      WITH CHECK (EXISTS (
        SELECT 1 FROM public.admin_users AS admin
        WHERE admin.user_id = auth.uid()
      ));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'section_activity_assignments'
      AND policyname = 'Admins can delete section activity assignments'
  ) THEN
    CREATE POLICY "Admins can delete section activity assignments"
      ON public.section_activity_assignments FOR DELETE TO authenticated
      USING (EXISTS (
        SELECT 1 FROM public.admin_users AS admin
        WHERE admin.user_id = auth.uid()
      ));
  END IF;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.section_activity_assignments TO authenticated;

COMMENT ON TABLE public.section_activity_assignments IS
  'Administrator-assigned fixed Library and No Class periods for class sections.';

NOTIFY pgrst, 'reload schema';
