# Backend SQL migration prerequisites

The repository contains versioned, incremental SQL files in this directory, but it does not contain a baseline schema migration or Supabase migration-runner configuration/ledger. The files therefore do not initialize an empty PostgreSQL database.

Before applying these migrations in a development project, provision the application's existing base schema using the project's separately managed setup. At minimum, the faculty identity migration expects `public.faculty(id uuid)`, `public.admin_users(user_id uuid)`, and Supabase Auth's `auth.users(id uuid)`. The feedback migrations additionally require `public.faculty_user_mappings(faculty_id uuid, auth_user_id uuid)`.

Apply versioned files once, in timestamp order, and record which versions were applied in the chosen migration process. Do not replay a completed migration file manually. `20261231_timetable_feedback_upgrade_and_migration_safety.sql` is a forward-only upgrade after `20261230_timetable_candidate_feedback.sql`; its trigger and policy creation guards make that upgrade safe to retry after successful completion.

The feedback migration preserves faculty attribution with `ON DELETE RESTRICT`. Faculty records with feedback should be deactivated using the existing `faculty.is_active` field rather than permanently deleted. Faculty members included in a candidate may read the complete candidate snapshot so they can evaluate the timetable in context; this visibility is enforced by candidate-level RLS.
