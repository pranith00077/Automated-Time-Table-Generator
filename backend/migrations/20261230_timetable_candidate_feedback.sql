-- Persist the selected preview candidate's real quality features and collect
-- authenticated administrator/faculty feedback. Install after the faculty
-- identity mapping migration. This migration is not applied by the backend.
BEGIN;

DO $$
BEGIN
  IF to_regclass('public.admin_users') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'admin_users'
          AND column_name = 'user_id' AND data_type = 'uuid'
     ) THEN
    RAISE EXCEPTION 'Expected public.admin_users.user_id UUID for feedback administrator authorization.';
  END IF;
  IF to_regclass('public.faculty_user_mappings') IS NULL
     OR to_regclass('auth.users') IS NULL
     OR to_regclass('public.faculty') IS NULL THEN
    RAISE EXCEPTION 'Expected faculty_user_mappings, public.faculty, and auth.users before installing feedback.';
  END IF;
  IF NOT EXISTS (
       SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'faculty' AND column_name = 'id'
          AND data_type = 'uuid'
     ) OR NOT EXISTS (
       SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'faculty_user_mappings'
          AND column_name = 'faculty_id' AND data_type = 'uuid'
     ) OR NOT EXISTS (
       SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'faculty_user_mappings'
          AND column_name = 'auth_user_id' AND data_type = 'uuid'
     ) THEN
    RAISE EXCEPTION 'Expected UUID faculty and faculty_user_mappings identity columns.';
  END IF;
END $$;

-- Generation previews are not saved timetable runs. This small registry stores
-- only the selected candidate reference, faculty scope, and exact extracted
-- feature values needed to verify a later feedback submission.
CREATE TABLE IF NOT EXISTS public.timetable_generation_candidates (
  generation_group_id uuid NOT NULL,
  candidate_signature text NOT NULL
    CHECK (candidate_signature ~ '^[0-9a-f]{64}$'),
  faculty_ids uuid[] NOT NULL DEFAULT '{}',
  feature_snapshot jsonb NOT NULL
    CHECK (jsonb_typeof(feature_snapshot) = 'object'),
  candidate_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(candidate_snapshot) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (generation_group_id, candidate_signature)
);

ALTER TABLE public.timetable_generation_candidates
  ADD COLUMN IF NOT EXISTS candidate_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(candidate_snapshot) = 'object');

CREATE INDEX IF NOT EXISTS timetable_generation_candidates_created_at_idx
  ON public.timetable_generation_candidates (created_at DESC);

CREATE TABLE IF NOT EXISTS public.timetable_candidate_feedback (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  generation_group_id uuid NOT NULL,
  candidate_signature text NOT NULL,
  reviewer_auth_user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  reviewer_type text NOT NULL CHECK (reviewer_type IN ('administrator', 'faculty')),
  faculty_id uuid REFERENCES public.faculty (id) ON DELETE RESTRICT,
  rating smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comments text CHECK (comments IS NULL OR length(comments) <= 4000),
  categories jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(categories) = 'object'),
  feature_snapshot jsonb NOT NULL
    CHECK (jsonb_typeof(feature_snapshot) = 'object'),
  rubric_version text NOT NULL DEFAULT 'v1' CHECK (length(rubric_version) BETWEEN 1 AND 32),
  submitted_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT timetable_candidate_feedback_reviewer_shape CHECK (
    (reviewer_type = 'administrator' AND faculty_id IS NULL)
    OR (reviewer_type = 'faculty' AND faculty_id IS NOT NULL)
  ),
  CONSTRAINT timetable_candidate_feedback_candidate_fk
    FOREIGN KEY (generation_group_id, candidate_signature)
    REFERENCES public.timetable_generation_candidates (generation_group_id, candidate_signature)
    ON DELETE RESTRICT,
  CONSTRAINT timetable_candidate_feedback_once_per_reviewer
    UNIQUE (generation_group_id, candidate_signature, reviewer_auth_user_id)
);

CREATE INDEX IF NOT EXISTS timetable_candidate_feedback_reviewer_type_idx
  ON public.timetable_candidate_feedback (reviewer_type, submitted_at DESC);
CREATE INDEX IF NOT EXISTS timetable_candidate_feedback_group_idx
  ON public.timetable_candidate_feedback (generation_group_id, candidate_signature);

-- Candidate feature values always come from generation, even if a caller
-- submits directly through PostgREST instead of the FastAPI endpoint.
CREATE OR REPLACE FUNCTION public.set_timetable_feedback_feature_snapshot()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
DECLARE
  registered_features jsonb;
BEGIN
  SELECT candidate.feature_snapshot INTO registered_features
    FROM public.timetable_generation_candidates AS candidate
   WHERE candidate.generation_group_id = NEW.generation_group_id
     AND candidate.candidate_signature = NEW.candidate_signature;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Generated candidate is not visible or does not exist.' USING ERRCODE = '23503';
  END IF;
  NEW.feature_snapshot := registered_features;
  RETURN NEW;
END;
$$;

CREATE TRIGGER timetable_feedback_feature_snapshot_trigger
  BEFORE INSERT ON public.timetable_candidate_feedback
  FOR EACH ROW EXECUTE FUNCTION public.set_timetable_feedback_feature_snapshot();

ALTER TABLE public.timetable_generation_candidates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.timetable_candidate_feedback ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Administrators register generated timetable candidates"
  ON public.timetable_generation_candidates FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (SELECT 1 FROM public.admin_users admin WHERE admin.user_id = auth.uid())
  );
CREATE POLICY "Administrators and involved faculty read generated candidates"
  ON public.timetable_generation_candidates FOR SELECT TO authenticated
  USING (
    EXISTS (SELECT 1 FROM public.admin_users admin WHERE admin.user_id = auth.uid())
    OR EXISTS (
      SELECT 1 FROM public.faculty_user_mappings mapping
       WHERE mapping.auth_user_id = auth.uid()
         AND mapping.faculty_id = ANY (faculty_ids)
    )
  );

CREATE POLICY "Administrators and reviewers read timetable feedback"
  ON public.timetable_candidate_feedback FOR SELECT TO authenticated
  USING (
    reviewer_auth_user_id = auth.uid()
    OR EXISTS (SELECT 1 FROM public.admin_users admin WHERE admin.user_id = auth.uid())
  );
CREATE POLICY "Administrators submit administrator feedback"
  ON public.timetable_candidate_feedback FOR INSERT TO authenticated
  WITH CHECK (
    reviewer_auth_user_id = auth.uid()
    AND reviewer_type = 'administrator'
    AND faculty_id IS NULL
    AND EXISTS (SELECT 1 FROM public.admin_users admin WHERE admin.user_id = auth.uid())
  );
CREATE POLICY "Mapped faculty submit their own faculty feedback"
  ON public.timetable_candidate_feedback FOR INSERT TO authenticated
  WITH CHECK (
    reviewer_auth_user_id = auth.uid()
    AND reviewer_type = 'faculty'
    AND EXISTS (
      SELECT 1 FROM public.faculty_user_mappings mapping
       WHERE mapping.auth_user_id = auth.uid()
         AND mapping.faculty_id = timetable_candidate_feedback.faculty_id
    )
    AND EXISTS (
      SELECT 1 FROM public.timetable_generation_candidates candidate
       WHERE candidate.generation_group_id = timetable_candidate_feedback.generation_group_id
         AND candidate.candidate_signature = timetable_candidate_feedback.candidate_signature
         AND candidate.faculty_ids @> ARRAY[timetable_candidate_feedback.faculty_id]::uuid[]
    )
  );

REVOKE ALL ON public.timetable_generation_candidates FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.timetable_candidate_feedback FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_timetable_feedback_feature_snapshot() FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.timetable_generation_candidates TO authenticated;
GRANT SELECT, INSERT ON public.timetable_candidate_feedback TO authenticated;

COMMENT ON TABLE public.timetable_generation_candidates IS
  'Selected generated preview candidate references and exact quality feature snapshots used to validate feedback; not a saved timetable.';
COMMENT ON TABLE public.timetable_candidate_feedback IS
  'Human quality feedback on generated timetable candidates. Reviewer type and identity are enforced by RLS.';

NOTIFY pgrst, 'reload schema';
COMMIT;
