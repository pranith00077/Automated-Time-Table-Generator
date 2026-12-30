-- Adds presentation metadata used by subject management and official timetable exports.
-- Existing rows remain intact; application code can generate an abbreviation when blank.
BEGIN;

ALTER TABLE public.subjects
  ADD COLUMN IF NOT EXISTS abbreviation text;

ALTER TABLE public.faculty
  ADD COLUMN IF NOT EXISTS phone text;

WITH generated AS (
  SELECT subject.id,
         NULLIF(string_agg(
           CASE WHEN translate(term.word, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz') = 'database' THEN 'DB'
                ELSE translate(left(term.word, 1), 'abcdefghijklmnopqrstuvwxyz', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') END,
           '' ORDER BY term.ordinality
         ) FILTER (WHERE term.word <> '' AND translate(term.word, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz') NOT IN ('and', 'of', 'the', 'in', 'lab')), '') AS initialism,
         (translate(coalesce(subject.subject_type, ''), 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz') = 'lab'
           OR bool_or(translate(term.word, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz') = 'lab')) AS is_lab
    FROM public.subjects AS subject
    CROSS JOIN LATERAL regexp_split_to_table(
      coalesce(subject.subject_name, ''),
      '[^A-Za-z0-9]+'
    ) WITH ORDINALITY AS term(word, ordinality)
   GROUP BY subject.id, subject.subject_type, subject.subject_name
)
UPDATE public.subjects AS subject
   SET abbreviation = generated.initialism || CASE WHEN generated.is_lab THEN '-LAB' ELSE '' END
  FROM generated
 WHERE subject.id = generated.id
   AND generated.initialism IS NOT NULL
   AND (subject.abbreviation IS NULL OR subject.abbreviation = '');

COMMENT ON COLUMN public.subjects.abbreviation IS
  'Short subject label generated from the subject name and editable by an administrator.';

COMMENT ON COLUMN public.faculty.phone IS
  'Optional contact phone number for timetable subject details.';

NOTIFY pgrst, 'reload schema';

COMMIT;
