-- One-to-one mapping from a Supabase Auth user to an existing faculty record.
-- This migration validates the external base schema and does not create users
-- or faculty records.
BEGIN;

DO $$
BEGIN
  IF to_regclass('public.faculty') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'faculty'
          AND column_name = 'id' AND data_type = 'uuid'
     ) THEN
    RAISE EXCEPTION 'Unexpected schema: public.faculty.id UUID is required for faculty user mappings.';
  END IF;

  IF to_regclass('auth.users') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'auth' AND table_name = 'users'
          AND column_name = 'id' AND data_type = 'uuid'
     ) THEN
    RAISE EXCEPTION 'Unexpected schema: auth.users.id UUID is required for faculty user mappings.';
  END IF;

  IF to_regclass('public.admin_users') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'admin_users'
          AND column_name = 'user_id' AND data_type = 'uuid'
     ) THEN
    RAISE EXCEPTION 'Unexpected schema: public.admin_users.user_id UUID is required for administrator mapping authorization.';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.faculty_user_mappings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  faculty_id uuid NOT NULL
    REFERENCES public.faculty (id)
    ON UPDATE CASCADE ON DELETE CASCADE,
  auth_user_id uuid NOT NULL
    REFERENCES auth.users (id)
    ON UPDATE CASCADE ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT faculty_user_mappings_faculty_id_key UNIQUE (faculty_id),
  CONSTRAINT faculty_user_mappings_auth_user_id_key UNIQUE (auth_user_id)
);

-- The two UNIQUE constraints above create indexes used by identity lookup and
-- enforce the one-to-one mapping in both directions. This supports admin audit
-- and list ordering without a table scan.
CREATE INDEX IF NOT EXISTS faculty_user_mappings_created_at_idx
  ON public.faculty_user_mappings (created_at);

ALTER TABLE public.faculty_user_mappings ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
     WHERE schemaname = 'public' AND tablename = 'faculty_user_mappings'
       AND policyname = 'Admins and mapped faculty can read faculty user mappings'
  ) THEN
    CREATE POLICY "Admins and mapped faculty can read faculty user mappings"
      ON public.faculty_user_mappings FOR SELECT TO authenticated
      USING (
        auth_user_id = auth.uid()
        OR EXISTS (
          SELECT 1 FROM public.admin_users AS admin
           WHERE admin.user_id = auth.uid()
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
     WHERE schemaname = 'public' AND tablename = 'faculty_user_mappings'
       AND policyname = 'Admins can add faculty user mappings'
  ) THEN
    CREATE POLICY "Admins can add faculty user mappings"
      ON public.faculty_user_mappings FOR INSERT TO authenticated
      WITH CHECK (EXISTS (
        SELECT 1 FROM public.admin_users AS admin
         WHERE admin.user_id = auth.uid()
      ));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
     WHERE schemaname = 'public' AND tablename = 'faculty_user_mappings'
       AND policyname = 'Admins can update faculty user mappings'
  ) THEN
    CREATE POLICY "Admins can update faculty user mappings"
      ON public.faculty_user_mappings FOR UPDATE TO authenticated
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
     WHERE schemaname = 'public' AND tablename = 'faculty_user_mappings'
       AND policyname = 'Admins can delete faculty user mappings'
  ) THEN
    CREATE POLICY "Admins can delete faculty user mappings"
      ON public.faculty_user_mappings FOR DELETE TO authenticated
      USING (EXISTS (
        SELECT 1 FROM public.admin_users AS admin
         WHERE admin.user_id = auth.uid()
      ));
  END IF;
END $$;

REVOKE ALL ON public.faculty_user_mappings FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.faculty_user_mappings TO authenticated;

COMMENT ON TABLE public.faculty_user_mappings IS
  'One-to-one identity mapping from Supabase Auth users to existing faculty records. Administrators manage mappings; faculty can read only their own mapping.';

NOTIFY pgrst, 'reload schema';
COMMIT;
