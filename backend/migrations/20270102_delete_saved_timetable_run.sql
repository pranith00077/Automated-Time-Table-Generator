-- Delete one saved timetable version and its snapshot entries atomically.
-- This migration is installed separately; adding the file does not change data.
BEGIN;

CREATE OR REPLACE FUNCTION public.delete_saved_timetable_run(p_run_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  saved_run public.timetable_runs%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.admin_users AS admin WHERE admin.user_id = auth.uid()
  ) THEN
    RAISE EXCEPTION 'Administrator access is required to delete a saved timetable.' USING ERRCODE = '42501';
  END IF;

  SELECT run.* INTO saved_run
    FROM public.timetable_runs AS run
   WHERE run.id = p_run_id
   FOR UPDATE;
  IF NOT FOUND OR saved_run.save_request_id IS NULL THEN
    RAISE EXCEPTION 'Saved timetable version was not found.' USING ERRCODE = 'P0002';
  END IF;

  DELETE FROM public.timetable_entries WHERE timetable_run_id = p_run_id;
  DELETE FROM public.timetable_runs WHERE id = p_run_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.delete_saved_timetable_run(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_saved_timetable_run(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
