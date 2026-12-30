-- Section-specific primary and assistant faculty roles for laboratory subjects.
-- Review and apply manually. No existing faculty or subject records are changed.
BEGIN;

DO $$
BEGIN
  IF to_regclass('public.class_sections') IS NULL
     OR to_regclass('public.subjects') IS NULL
     OR to_regclass('public.faculty') IS NULL
     OR to_regclass('public.faculty_branches') IS NULL
     OR to_regclass('public.admin_users') IS NULL THEN
    RAISE EXCEPTION 'Expected class_sections, subjects, faculty, faculty_branches, and admin_users tables.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='class_sections' AND column_name='branch_id')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='class_sections' AND column_name='id')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='class_sections' AND column_name='year_of_study')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='class_sections' AND column_name='semester_number')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='subjects' AND column_name='id')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='subjects' AND column_name='branch_id')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='subjects' AND column_name='year_of_study')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='subjects' AND column_name='semester_number')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='subjects' AND column_name='subject_type')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='subjects' AND column_name='activity_type')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='faculty' AND column_name='id')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='faculty' AND column_name='is_active') THEN
    RAISE EXCEPTION 'Unexpected schema: section, subject, and faculty columns required by laboratory assignments are missing.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='faculty_branches' AND column_name='faculty_id')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='faculty_branches' AND column_name='branch_id')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='admin_users' AND column_name='user_id') THEN
    RAISE EXCEPTION 'Unexpected schema: faculty branch eligibility and administrator identity columns are required.';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.laboratory_faculty_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  section_id uuid NOT NULL REFERENCES public.class_sections(id) ON DELETE CASCADE,
  subject_id uuid NOT NULL REFERENCES public.subjects(id) ON DELETE CASCADE,
  primary_faculty_id uuid NOT NULL REFERENCES public.faculty(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT laboratory_faculty_assignments_section_subject_key UNIQUE (section_id, subject_id)
);

CREATE TABLE IF NOT EXISTS public.laboratory_assistant_faculty (
  assignment_id uuid NOT NULL REFERENCES public.laboratory_faculty_assignments(id) ON DELETE CASCADE,
  faculty_id uuid NOT NULL REFERENCES public.faculty(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT laboratory_assistant_faculty_pkey PRIMARY KEY (assignment_id, faculty_id)
);

CREATE INDEX IF NOT EXISTS laboratory_faculty_assignments_subject_idx
  ON public.laboratory_faculty_assignments (subject_id);
CREATE INDEX IF NOT EXISTS laboratory_assistant_faculty_faculty_idx
  ON public.laboratory_assistant_faculty (faculty_id);

ALTER TABLE public.laboratory_faculty_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.laboratory_assistant_faculty ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='laboratory_faculty_assignments' AND policyname='laboratory faculty admin read') THEN
    CREATE POLICY "laboratory faculty admin read" ON public.laboratory_faculty_assignments
      FOR SELECT TO authenticated USING (EXISTS (SELECT 1 FROM public.admin_users AS admin WHERE admin.user_id = auth.uid()));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='laboratory_assistant_faculty' AND policyname='laboratory assistants admin read') THEN
    CREATE POLICY "laboratory assistants admin read" ON public.laboratory_assistant_faculty
      FOR SELECT TO authenticated USING (EXISTS (SELECT 1 FROM public.admin_users AS admin WHERE admin.user_id = auth.uid()));
  END IF;
END $$;

REVOKE ALL ON TABLE public.laboratory_faculty_assignments FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.laboratory_assistant_faculty FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.laboratory_faculty_assignments, public.laboratory_assistant_faculty TO authenticated;

CREATE OR REPLACE FUNCTION public.save_laboratory_faculty_assignment(
  p_section_id uuid,
  p_subject_id uuid,
  p_primary_faculty_id uuid,
  p_assistant_faculty_ids uuid[]
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_assignment_id uuid;
  v_branch_id uuid;
  v_section_year integer;
  v_section_semester integer;
  v_subject_branch_id uuid;
  v_subject_year integer;
  v_subject_semester integer;
  v_subject_type text;
  v_activity_type text;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (SELECT 1 FROM public.admin_users AS admin WHERE admin.user_id = auth.uid()) THEN
    RAISE EXCEPTION 'Administrator access is required.' USING ERRCODE = '42501';
  END IF;
  IF p_assistant_faculty_ids IS NULL OR cardinality(p_assistant_faculty_ids) < 1 THEN
    RAISE EXCEPTION 'At least one assistant faculty member is required.' USING ERRCODE = '22023';
  END IF;
  IF cardinality(p_assistant_faculty_ids) <> (SELECT count(DISTINCT member_id) FROM unnest(p_assistant_faculty_ids) AS member_id)
     OR p_primary_faculty_id = ANY(p_assistant_faculty_ids) THEN
    RAISE EXCEPTION 'Faculty roles must be unique.' USING ERRCODE = '22023';
  END IF;

  SELECT section.branch_id, section.year_of_study, section.semester_number,
         subject.branch_id, subject.year_of_study, subject.semester_number,
         lower(coalesce(subject.subject_type, '')), lower(coalesce(subject.activity_type, 'normal'))
    INTO v_branch_id, v_section_year, v_section_semester,
         v_subject_branch_id, v_subject_year, v_subject_semester, v_subject_type, v_activity_type
    FROM public.class_sections AS section
    JOIN public.subjects AS subject ON subject.id = p_subject_id
   WHERE section.id = p_section_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Section or subject was not found.' USING ERRCODE = '23503';
  END IF;
  IF v_branch_id IS DISTINCT FROM v_subject_branch_id
     OR v_section_year IS DISTINCT FROM v_subject_year
     OR v_section_semester IS DISTINCT FROM v_subject_semester THEN
    RAISE EXCEPTION 'Subject is not offered to this section and branch.' USING ERRCODE = '22023';
  END IF;
  IF v_subject_type <> 'lab' OR v_activity_type <> 'normal' THEN
    RAISE EXCEPTION 'Only normal laboratory subjects can have faculty roles.' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM unnest(array[p_primary_faculty_id] || p_assistant_faculty_ids) AS member_id
    WHERE NOT EXISTS (
      SELECT 1 FROM public.faculty AS faculty
      JOIN public.faculty_branches AS eligibility ON eligibility.faculty_id = faculty.id
      WHERE faculty.id = member_id AND faculty.is_active IS TRUE AND eligibility.branch_id = v_branch_id
    )
  ) THEN
    RAISE EXCEPTION 'All assigned faculty must be active and eligible for the section branch.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.laboratory_faculty_assignments (section_id, subject_id, primary_faculty_id)
  VALUES (p_section_id, p_subject_id, p_primary_faculty_id)
  ON CONFLICT (section_id, subject_id) DO UPDATE
    SET primary_faculty_id = EXCLUDED.primary_faculty_id, updated_at = now()
  RETURNING id INTO v_assignment_id;

  DELETE FROM public.laboratory_assistant_faculty WHERE assignment_id = v_assignment_id;
  INSERT INTO public.laboratory_assistant_faculty (assignment_id, faculty_id)
    SELECT v_assignment_id, member_id FROM unnest(p_assistant_faculty_ids) AS member_id;
  RETURN v_assignment_id;
END;
$$;

REVOKE ALL ON FUNCTION public.save_laboratory_faculty_assignment(uuid, uuid, uuid, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_laboratory_faculty_assignment(uuid, uuid, uuid, uuid[]) TO authenticated;
ALTER FUNCTION public.save_laboratory_faculty_assignment(uuid, uuid, uuid, uuid[]) OWNER TO postgres;

COMMENT ON TABLE public.laboratory_faculty_assignments IS
  'One primary faculty assignment per laboratory subject offering in a specific class section.';
COMMENT ON TABLE public.laboratory_assistant_faculty IS
  'One or more assistant faculty rows attached to a section-specific laboratory faculty assignment.';

NOTIFY pgrst, 'reload schema';
COMMIT;
