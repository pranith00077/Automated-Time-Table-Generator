-- Authenticated faculty timetable reads. Review and apply manually.
-- The functions are owned by postgres, derive the faculty row from auth.uid(),
-- and return only saved, latest-per-section snapshots. Table RLS is unchanged.

CREATE OR REPLACE FUNCTION public.get_faculty_timetable_options()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
DECLARE
  mapped_faculty_id uuid;
  latest_year_id uuid;
  latest_year_of_study integer;
  latest_semester_number integer;
  available_years jsonb;
  options jsonb;
BEGIN
  SELECT mapping.faculty_id
    INTO mapped_faculty_id
    FROM public.faculty_user_mappings AS mapping
   WHERE mapping.auth_user_id = auth.uid()
   LIMIT 1;

  IF mapped_faculty_id IS NULL OR NOT EXISTS (
    SELECT 1
      FROM public.faculty AS member
     WHERE member.id = mapped_faculty_id
       AND member.is_active IS TRUE
  ) THEN
    RAISE EXCEPTION 'An active faculty identity mapping is required.' USING ERRCODE = '42501';
  END IF;

  WITH section_versions AS (
    SELECT run.id AS run_id,
           run.academic_year_id,
           run.created_at,
           COALESCE(run.version_number, 0) AS version_number,
           snapshot.value->>'section_id' AS section_id,
           (snapshot.value->>'year_of_study')::integer AS year_of_study,
           (snapshot.value->>'semester_number')::integer AS semester_number
      FROM public.timetable_runs AS run
      CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(
        COALESCE(run.section_snapshots, '[]'::jsonb)
      ) AS snapshot(value)
     WHERE run.save_request_id IS NOT NULL
       AND snapshot.value->>'section_id' IS NOT NULL
       AND snapshot.value->>'year_of_study' IN ('1', '2', '3', '4')
       AND snapshot.value->>'semester_number' IN ('1', '2')
  ), latest_section_versions AS (
    SELECT DISTINCT ON (section_versions.academic_year_id,
                        section_versions.section_id,
                        section_versions.year_of_study,
                        section_versions.semester_number)
           section_versions.*
      FROM section_versions
     ORDER BY section_versions.academic_year_id,
              section_versions.section_id,
              section_versions.year_of_study,
              section_versions.semester_number,
              section_versions.created_at DESC,
              section_versions.version_number DESC,
              section_versions.run_id DESC
  ), latest_assignments AS (
    SELECT latest_section_versions.academic_year_id,
           latest_section_versions.year_of_study,
           latest_section_versions.semester_number,
           latest_section_versions.created_at,
           latest_section_versions.version_number,
           latest_section_versions.run_id
      FROM latest_section_versions
      JOIN public.timetable_entries AS entry
        ON entry.timetable_run_id = latest_section_versions.run_id
       AND entry.section_id::text = latest_section_versions.section_id
     WHERE entry.entry_snapshot->>'year_of_study' = latest_section_versions.year_of_study::text
       AND entry.entry_snapshot->>'semester_number' = latest_section_versions.semester_number::text
       AND (
         entry.entry_snapshot->>'faculty_id' = mapped_faculty_id::text
         OR EXISTS (
           SELECT 1
             FROM pg_catalog.jsonb_array_elements(
               CASE
                 WHEN pg_catalog.jsonb_typeof(entry.entry_snapshot->'assistant_faculty') = 'array'
                 THEN entry.entry_snapshot->'assistant_faculty'
                 ELSE '[]'::jsonb
               END
             ) AS assistant(value)
            WHERE assistant.value->>'faculty_id' = mapped_faculty_id::text
         )
       )
  )
  SELECT (
           SELECT assignment.academic_year_id
             FROM latest_assignments AS assignment
            ORDER BY assignment.created_at DESC,
                     assignment.version_number DESC,
                     assignment.run_id DESC
            LIMIT 1
         ),
         (
           SELECT assignment.year_of_study
             FROM latest_assignments AS assignment
            ORDER BY assignment.created_at DESC,
                     assignment.version_number DESC,
                     assignment.run_id DESC
            LIMIT 1
         ),
         (
           SELECT assignment.semester_number
             FROM latest_assignments AS assignment
            ORDER BY assignment.created_at DESC,
                     assignment.version_number DESC,
                     assignment.run_id DESC
            LIMIT 1
         ),
         COALESCE((
           SELECT pg_catalog.jsonb_agg(years.year_of_study ORDER BY years.year_of_study)
             FROM (
               SELECT DISTINCT assignment.year_of_study
                 FROM latest_assignments AS assignment
             ) AS years
         ), '[]'::jsonb)
    INTO latest_year_id, latest_year_of_study, latest_semester_number, available_years
    FROM (SELECT 1) AS singleton;

  SELECT pg_catalog.jsonb_build_object(
    'academic_years', COALESCE(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object('id', year.id, 'name', year.name, 'is_active', year.is_active)
        ORDER BY year.start_date DESC
      ),
      '[]'::jsonb
    ),
    'years_of_study', available_years,
    'semesters', pg_catalog.jsonb_build_array(1, 2),
    'default_academic_year_id', latest_year_id,
    'default_year_of_study', latest_year_of_study,
    'default_semester', latest_semester_number
  )
    INTO options
    FROM public.academic_years AS year;

  RETURN options;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_faculty_saved_timetable(
  p_academic_year_id uuid,
  p_year_of_study integer,
  p_semester_number integer
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
DECLARE
  mapped_faculty_id uuid;
  result jsonb;
BEGIN
  IF p_academic_year_id IS NULL
     OR p_year_of_study IS NULL
     OR p_year_of_study NOT IN (1, 2, 3, 4)
     OR p_semester_number IS NULL
     OR p_semester_number NOT IN (1, 2) THEN
    RAISE EXCEPTION 'Academic session, year of study (1 through 4), and semester (1 or 2) are required.'
      USING ERRCODE = '22023';
  END IF;

  SELECT mapping.faculty_id
    INTO mapped_faculty_id
    FROM public.faculty_user_mappings AS mapping
   WHERE mapping.auth_user_id = auth.uid()
   LIMIT 1;

  IF mapped_faculty_id IS NULL OR NOT EXISTS (
    SELECT 1
      FROM public.faculty AS member
     WHERE member.id = mapped_faculty_id
       AND member.is_active IS TRUE
  ) THEN
    RAISE EXCEPTION 'An active faculty identity mapping is required.' USING ERRCODE = '42501';
  END IF;

  WITH faculty_period_sections AS (
    -- This only identifies relevant section IDs. Version selection below is
    -- performed across every saved run for those sections, before faculty
    -- entries are selected, so superseded assignments cannot leak through.
    SELECT DISTINCT run.academic_year_id,
           snapshot.value->>'section_id' AS section_id,
           (snapshot.value->>'year_of_study')::integer AS year_of_study,
           (snapshot.value->>'semester_number')::integer AS semester_number
      FROM public.timetable_runs AS run
      CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(
        COALESCE(run.section_snapshots, '[]'::jsonb)
      ) AS snapshot(value)
      JOIN public.timetable_entries AS entry
        ON entry.timetable_run_id = run.id
       AND entry.section_id::text = snapshot.value->>'section_id'
     WHERE run.save_request_id IS NOT NULL
       AND run.academic_year_id = p_academic_year_id
       AND snapshot.value->>'year_of_study' = p_year_of_study::text
       AND snapshot.value->>'semester_number' = p_semester_number::text
       AND entry.entry_snapshot->>'year_of_study' = p_year_of_study::text
       AND entry.entry_snapshot->>'semester_number' = p_semester_number::text
       AND (
         entry.entry_snapshot->>'faculty_id' = mapped_faculty_id::text
         OR EXISTS (
           SELECT 1
             FROM pg_catalog.jsonb_array_elements(
               CASE
                 WHEN pg_catalog.jsonb_typeof(entry.entry_snapshot->'assistant_faculty') = 'array'
                 THEN entry.entry_snapshot->'assistant_faculty'
                 ELSE '[]'::jsonb
               END
             ) AS assistant(value)
            WHERE assistant.value->>'faculty_id' = mapped_faculty_id::text
         )
       )
  ), candidate_section_versions AS (
    SELECT run.id AS run_id,
           run.academic_year_id,
           run.created_at,
           COALESCE(run.version_number, 0) AS version_number,
           snapshot.value AS section_snapshot,
           snapshot.value->>'section_id' AS section_id
      FROM public.timetable_runs AS run
      CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(
        COALESCE(run.section_snapshots, '[]'::jsonb)
      ) AS snapshot(value)
      JOIN faculty_period_sections AS relevant
        ON relevant.academic_year_id = run.academic_year_id
       AND relevant.section_id = snapshot.value->>'section_id'
       AND relevant.year_of_study = (snapshot.value->>'year_of_study')::integer
       AND relevant.semester_number = (snapshot.value->>'semester_number')::integer
     WHERE run.save_request_id IS NOT NULL
       AND run.academic_year_id = p_academic_year_id
       AND snapshot.value->>'year_of_study' = p_year_of_study::text
       AND snapshot.value->>'semester_number' = p_semester_number::text
  ), latest_section_versions AS (
    -- Match build_faculty_timetable(): saved runs are ordered by created_at,
    -- version_number, then run ID, descending, and the first run per section wins.
    SELECT DISTINCT ON (candidate.section_id)
           candidate.*
      FROM candidate_section_versions AS candidate
     ORDER BY candidate.section_id,
              candidate.created_at DESC,
              candidate.version_number DESC,
              candidate.run_id DESC
  ), scoped_runs AS (
    SELECT run.id AS run_id,
           pg_catalog.jsonb_set(
             pg_catalog.jsonb_set(
               pg_catalog.to_jsonb(run),
               '{section_snapshots}',
               pg_catalog.jsonb_agg(latest.section_snapshot ORDER BY latest.section_id),
               true
             ),
             '{section_ids_snapshot}',
             pg_catalog.jsonb_agg(pg_catalog.to_jsonb(latest.section_id) ORDER BY latest.section_id),
             true
           ) AS run_snapshot
      FROM latest_section_versions AS latest
      JOIN public.timetable_runs AS run ON run.id = latest.run_id
     GROUP BY run.id
  ), faculty_entries AS (
    SELECT entry.*
      FROM latest_section_versions AS latest
      JOIN public.timetable_entries AS entry
        ON entry.timetable_run_id = latest.run_id
       AND entry.section_id::text = latest.section_id
     WHERE entry.entry_snapshot->>'year_of_study' = p_year_of_study::text
       AND entry.entry_snapshot->>'semester_number' = p_semester_number::text
       AND (
         entry.entry_snapshot->>'faculty_id' = mapped_faculty_id::text
         OR EXISTS (
           SELECT 1
             FROM pg_catalog.jsonb_array_elements(
               CASE
                 WHEN pg_catalog.jsonb_typeof(entry.entry_snapshot->'assistant_faculty') = 'array'
                 THEN entry.entry_snapshot->'assistant_faculty'
                 ELSE '[]'::jsonb
               END
             ) AS assistant(value)
            WHERE assistant.value->>'faculty_id' = mapped_faculty_id::text
         )
       )
  )
  SELECT pg_catalog.jsonb_build_object(
    'faculty', pg_catalog.jsonb_build_object('id', member.id, 'full_name', member.full_name, 'is_active', member.is_active),
    'academic_year', pg_catalog.jsonb_build_object('id', year.id, 'name', year.name, 'is_active', year.is_active),
    'year_of_study', p_year_of_study,
    'runs', COALESCE((SELECT pg_catalog.jsonb_agg(scoped.run_snapshot) FROM scoped_runs AS scoped), '[]'::jsonb),
    'entries', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(entry)) FROM faculty_entries AS entry), '[]'::jsonb)
  )
    INTO result
    FROM public.faculty AS member
    JOIN public.academic_years AS year ON year.id = p_academic_year_id
   WHERE member.id = mapped_faculty_id
     AND member.is_active IS TRUE;

  IF result IS NULL THEN
    RAISE EXCEPTION 'Active faculty member or academic session was not found.' USING ERRCODE = 'P0002';
  END IF;
  RETURN result;
END;
$function$;

-- Remove the earlier two-argument form if it was created from a reviewed draft.
DROP FUNCTION IF EXISTS public.get_faculty_saved_timetable(uuid, integer);
ALTER FUNCTION public.get_faculty_timetable_options() OWNER TO postgres;
ALTER FUNCTION public.get_faculty_saved_timetable(uuid, integer, integer) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.get_faculty_timetable_options() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_faculty_saved_timetable(uuid, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_faculty_timetable_options() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_faculty_saved_timetable(uuid, integer, integer) TO authenticated;
