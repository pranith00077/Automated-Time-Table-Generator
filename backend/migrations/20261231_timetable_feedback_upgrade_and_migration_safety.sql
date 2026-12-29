-- Forward-only feedback upgrade. Do not edit an earlier migration to deliver
-- these changes: this file is safe to apply once after 20261230, and its
-- object creation guards also make it safe to retry after a completed run.
BEGIN;

DO $$
BEGIN
  IF to_regclass('public.faculty_user_mappings') IS NULL
     OR to_regclass('public.timetable_generation_candidates') IS NULL
     OR to_regclass('public.timetable_candidate_feedback') IS NULL THEN
    RAISE EXCEPTION 'Apply the faculty mapping and timetable feedback migrations before this upgrade.';
  END IF;
  IF NOT EXISTS (
       SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'faculty'
          AND column_name = 'is_active' AND data_type = 'boolean'
     ) THEN
    RAISE EXCEPTION 'Expected public.faculty.is_active boolean for the existing faculty deactivation workflow.';
  END IF;
END $$;

-- Add the preview payload for installations where the initial feedback
-- migration was applied before faculty candidate review was added.
ALTER TABLE public.timetable_generation_candidates
  ADD COLUMN IF NOT EXISTS candidate_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(candidate_snapshot) = 'object');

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

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
     WHERE tgrelid = 'public.timetable_candidate_feedback'::regclass
       AND tgname = 'timetable_feedback_feature_snapshot_trigger'
       AND NOT tgisinternal
  ) THEN
    CREATE TRIGGER timetable_feedback_feature_snapshot_trigger
      BEFORE INSERT ON public.timetable_candidate_feedback
      FOR EACH ROW EXECUTE FUNCTION public.set_timetable_feedback_feature_snapshot();
  END IF;
END $$;

ALTER TABLE public.timetable_generation_candidates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.timetable_candidate_feedback ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public'
      AND tablename = 'timetable_generation_candidates'
      AND policyname = 'Administrators register generated timetable candidates'
  ) THEN
    CREATE POLICY "Administrators register generated timetable candidates"
      ON public.timetable_generation_candidates FOR INSERT TO authenticated
      WITH CHECK (EXISTS (
        SELECT 1 FROM public.admin_users admin WHERE admin.user_id = auth.uid()
      ));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public'
      AND tablename = 'timetable_generation_candidates'
      AND policyname = 'Administrators and involved faculty read generated candidates'
  ) THEN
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
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public'
      AND tablename = 'timetable_candidate_feedback'
      AND policyname = 'Administrators and reviewers read timetable feedback'
  ) THEN
    CREATE POLICY "Administrators and reviewers read timetable feedback"
      ON public.timetable_candidate_feedback FOR SELECT TO authenticated
      USING (
        reviewer_auth_user_id = auth.uid()
        OR EXISTS (SELECT 1 FROM public.admin_users admin WHERE admin.user_id = auth.uid())
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public'
      AND tablename = 'timetable_candidate_feedback'
      AND policyname = 'Administrators submit administrator feedback'
  ) THEN
    CREATE POLICY "Administrators submit administrator feedback"
      ON public.timetable_candidate_feedback FOR INSERT TO authenticated
      WITH CHECK (
        reviewer_auth_user_id = auth.uid()
        AND reviewer_type = 'administrator'
        AND faculty_id IS NULL
        AND EXISTS (SELECT 1 FROM public.admin_users admin WHERE admin.user_id = auth.uid())
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public'
      AND tablename = 'timetable_candidate_feedback'
      AND policyname = 'Mapped faculty submit their own faculty feedback'
  ) THEN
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
  END IF;
END $$;

REVOKE ALL ON FUNCTION public.set_timetable_feedback_feature_snapshot() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.timetable_generation_candidates FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.timetable_candidate_feedback FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.timetable_generation_candidates TO authenticated;
GRANT SELECT, INSERT ON public.timetable_candidate_feedback TO authenticated;

COMMENT ON TABLE public.timetable_generation_candidates IS
  'Selected generated timetable preview, full entry snapshot, and exact extracted quality features. A mapped faculty member may view the complete candidate when their faculty ID is included in faculty_ids.';
COMMENT ON COLUMN public.timetable_generation_candidates.candidate_snapshot IS
  'JSONB snapshot of the selected candidate timetable entries. Candidate-wide visibility to mapped faculty included in that candidate is intentional for whole-timetable review.';
COMMENT ON POLICY "Administrators and involved faculty read generated candidates"
  ON public.timetable_generation_candidates IS
  'Administrators can read all candidates. A mapped faculty member can read the complete preview only when their faculty ID appears in that candidate.';
COMMENT ON TABLE public.timetable_candidate_feedback IS
  'Human quality feedback on generated timetable candidates. Reviewer type and identity are enforced by RLS; candidate feature snapshots are copied by trigger.';
COMMENT ON FUNCTION public.set_timetable_feedback_feature_snapshot() IS
  'Copies the real generated quality feature snapshot for the referenced candidate before a feedback row is inserted.';

NOTIFY pgrst, 'reload schema';
COMMIT;
