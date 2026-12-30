-- Scoped Class Representative Coordinator assignments.
-- Review and apply manually. This migration does not alter existing faculty or timetable records.
BEGIN;

DO $$
BEGIN
  IF to_regclass('public.branches') IS NULL
     OR to_regclass('public.academic_years') IS NULL
     OR to_regclass('public.class_sections') IS NULL
     OR to_regclass('public.faculty') IS NULL
     OR to_regclass('public.faculty_branches') IS NULL
     OR to_regclass('public.admin_users') IS NULL THEN
    RAISE EXCEPTION 'Expected public.branches, public.academic_years, public.class_sections, public.faculty, public.faculty_branches, and public.admin_users tables.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'branches' AND column_name = 'id' AND data_type = 'uuid')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'academic_years' AND column_name = 'id' AND data_type = 'uuid')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'faculty' AND column_name = 'id' AND data_type = 'uuid')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'faculty' AND column_name = 'is_active')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'faculty' AND column_name = 'full_name')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'class_sections' AND column_name = 'branch_id' AND data_type = 'uuid')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'class_sections' AND column_name = 'academic_year_id' AND data_type = 'uuid')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'faculty_branches' AND column_name = 'faculty_id' AND data_type = 'uuid')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'faculty_branches' AND column_name = 'branch_id' AND data_type = 'uuid')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'admin_users' AND column_name = 'user_id' AND data_type = 'uuid') THEN
    RAISE EXCEPTION 'Unexpected schema: required identity, class-section scope, faculty branch eligibility, and faculty active/name columns must exist.';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.class_representative_coordinators (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  academic_year_id uuid NOT NULL REFERENCES public.academic_years(id) ON DELETE CASCADE,
  semester_number smallint NOT NULL CHECK (semester_number IN (1, 2)),
  faculty_id uuid NOT NULL REFERENCES public.faculty(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT class_representative_coordinators_scope_key UNIQUE (branch_id, academic_year_id, semester_number)
);

CREATE INDEX IF NOT EXISTS class_representative_coordinators_faculty_idx
  ON public.class_representative_coordinators (faculty_id);

ALTER TABLE public.class_representative_coordinators ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.class_representative_coordinators FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.class_representative_coordinators TO authenticated;

DROP POLICY IF EXISTS "Authenticated users can read CRC assignments" ON public.class_representative_coordinators;
CREATE POLICY "Authenticated users can read CRC assignments"
  ON public.class_representative_coordinators
  FOR SELECT TO authenticated
  USING (true);

CREATE OR REPLACE FUNCTION public.set_class_representative_coordinator(
  p_faculty_id uuid,
  p_branch_id uuid,
  p_academic_year_id uuid,
  p_semester_number smallint,
  p_set_as_crc boolean
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.admin_users AS admin WHERE admin.user_id = auth.uid()
  ) THEN
    RAISE EXCEPTION 'Administrator access is required to manage CRC assignments.' USING ERRCODE = '42501';
  END IF;

  IF p_faculty_id IS NULL OR p_branch_id IS NULL OR p_academic_year_id IS NULL
     OR p_semester_number IS NULL OR p_semester_number NOT IN (1, 2) OR p_set_as_crc IS NULL THEN
    RAISE EXCEPTION 'A faculty member, branch, academic year, semester, and assignment action are required.' USING ERRCODE = '22023';
  END IF;

  IF p_set_as_crc THEN
    -- Academic years are global records. A configured class section is the
    -- existing relationship that associates an academic year with a branch.
    IF NOT EXISTS (
      SELECT 1 FROM public.class_sections AS section
      WHERE section.branch_id = p_branch_id
        AND section.academic_year_id = p_academic_year_id
    ) THEN
      RAISE EXCEPTION 'The selected academic year has no configured class sections for this branch.' USING ERRCODE = '23514';
    END IF;

    -- Match Faculty management and generation: branch eligibility is explicit
    -- in faculty_branches and is never inferred from faculty.department.
    IF NOT EXISTS (
      SELECT 1 FROM public.faculty_branches AS eligibility
      WHERE eligibility.faculty_id = p_faculty_id
        AND eligibility.branch_id = p_branch_id
    ) THEN
      RAISE EXCEPTION 'The selected faculty member is not eligible for this branch.' USING ERRCODE = '23514';
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM public.faculty AS faculty
      WHERE faculty.id = p_faculty_id AND faculty.is_active IS TRUE
    ) THEN
      RAISE EXCEPTION 'Only an existing active faculty member can be assigned as CRC.' USING ERRCODE = '23514';
    END IF;

    INSERT INTO public.class_representative_coordinators (
      branch_id, academic_year_id, semester_number, faculty_id, updated_at
    ) VALUES (
      p_branch_id, p_academic_year_id, p_semester_number, p_faculty_id, now()
    )
    ON CONFLICT (branch_id, academic_year_id, semester_number)
    DO UPDATE SET faculty_id = EXCLUDED.faculty_id, updated_at = now();
  ELSE
    DELETE FROM public.class_representative_coordinators AS assignment
    WHERE assignment.branch_id = p_branch_id
      AND assignment.academic_year_id = p_academic_year_id
      AND assignment.semester_number = p_semester_number
      AND assignment.faculty_id = p_faculty_id;
  END IF;
END;
$$;

ALTER FUNCTION public.set_class_representative_coordinator(uuid, uuid, uuid, smallint, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.set_class_representative_coordinator(uuid, uuid, uuid, smallint, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_class_representative_coordinator(uuid, uuid, uuid, smallint, boolean) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
