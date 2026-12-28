-- Adds explicit branch eligibility for centrally stored faculty records.
-- This migration validates the existing UUID schema before creating anything.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM (VALUES
        ('faculty', 'id'),
        ('branches', 'id'),
        ('subjects', 'id'),
        ('subjects', 'branch_id'),
        ('faculty_subjects', 'faculty_id'),
        ('faculty_subjects', 'subject_id'),
        ('admin_users', 'user_id')
      ) AS required(table_name, column_name)
     WHERE NOT EXISTS (
       SELECT 1
         FROM information_schema.columns AS column_info
        WHERE column_info.table_schema = 'public'
          AND column_info.table_name = required.table_name
          AND column_info.column_name = required.column_name
          AND column_info.data_type = 'uuid'
     )
  ) THEN
    RAISE EXCEPTION 'Unexpected schema: faculty/branch IDs, faculty_subjects links, subjects.branch_id, and admin_users.user_id must exist as UUID columns.';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.faculty_branches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  faculty_id uuid NOT NULL
    REFERENCES public.faculty (id)
    ON UPDATE CASCADE ON DELETE CASCADE,
  branch_id uuid NOT NULL
    REFERENCES public.branches (id)
    ON UPDATE CASCADE ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT faculty_branches_faculty_branch_key UNIQUE (faculty_id, branch_id)
);

CREATE INDEX IF NOT EXISTS faculty_branches_branch_id_idx
  ON public.faculty_branches (branch_id);

-- A linked subject confirms eligibility. The free-text faculty.department
-- field is intentionally not used to infer branch membership.
INSERT INTO public.faculty_branches (faculty_id, branch_id)
SELECT DISTINCT assignment.faculty_id, subject.branch_id
  FROM public.faculty_subjects AS assignment
  JOIN public.subjects AS subject ON subject.id = assignment.subject_id
 WHERE assignment.faculty_id IS NOT NULL
   AND subject.branch_id IS NOT NULL
ON CONFLICT (faculty_id, branch_id) DO NOTHING;

ALTER TABLE public.faculty_branches ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
     WHERE schemaname = 'public' AND tablename = 'faculty_branches'
       AND policyname = 'Admins can read faculty branch eligibility'
  ) THEN
    CREATE POLICY "Admins can read faculty branch eligibility"
      ON public.faculty_branches FOR SELECT TO authenticated
      USING (EXISTS (
        SELECT 1 FROM public.admin_users AS admin
         WHERE admin.user_id = auth.uid()
      ));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
     WHERE schemaname = 'public' AND tablename = 'faculty_branches'
       AND policyname = 'Admins can add faculty branch eligibility'
  ) THEN
    CREATE POLICY "Admins can add faculty branch eligibility"
      ON public.faculty_branches FOR INSERT TO authenticated
      WITH CHECK (EXISTS (
        SELECT 1 FROM public.admin_users AS admin
         WHERE admin.user_id = auth.uid()
      ));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
     WHERE schemaname = 'public' AND tablename = 'faculty_branches'
       AND policyname = 'Admins can update faculty branch eligibility'
  ) THEN
    CREATE POLICY "Admins can update faculty branch eligibility"
      ON public.faculty_branches FOR UPDATE TO authenticated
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
     WHERE schemaname = 'public' AND tablename = 'faculty_branches'
       AND policyname = 'Admins can delete faculty branch eligibility'
  ) THEN
    CREATE POLICY "Admins can delete faculty branch eligibility"
      ON public.faculty_branches FOR DELETE TO authenticated
      USING (EXISTS (
        SELECT 1 FROM public.admin_users AS admin
         WHERE admin.user_id = auth.uid()
      ));
  END IF;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.faculty_branches TO authenticated;

COMMENT ON TABLE public.faculty_branches IS
  'Explicit branch eligibility for centrally stored faculty. Existing faculty_subjects links seed confirmed eligibility.';

NOTIFY pgrst, 'reload schema';
