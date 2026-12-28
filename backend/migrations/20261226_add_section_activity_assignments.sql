-- Fixed Library and No Class periods belong to a class section and an
-- existing configured time slot. Existing academic and timetable rows remain.
CREATE TABLE IF NOT EXISTS public.section_activity_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  section_id uuid NOT NULL
    REFERENCES public.class_sections (id)
    ON UPDATE CASCADE ON DELETE CASCADE,
  time_slot_id uuid NOT NULL
    REFERENCES public.time_slots (id)
    ON UPDATE CASCADE ON DELETE CASCADE,
  activity_type text NOT NULL
    CONSTRAINT section_activity_assignments_activity_type_check
    CHECK (activity_type IN ('library', 'no_class')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT section_activity_assignments_section_slot_key
    UNIQUE (section_id, time_slot_id)
);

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
