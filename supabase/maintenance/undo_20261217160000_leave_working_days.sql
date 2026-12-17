-- Undo: stop the server counting, put back the old day counts, remove the new functions and table.
DROP TRIGGER IF EXISTS trg_leave_requests_set_days ON public.leave_requests;
UPDATE public.leave_requests r SET total_days = b.old_total_days
  FROM public._leave_days_backup_20261217 b WHERE b.id = r.id;
DROP TABLE IF EXISTS public._leave_days_backup_20261217;
DROP FUNCTION IF EXISTS public._leave_requests_set_days();
DROP FUNCTION IF EXISTS public._leave_request_days(uuid, text, date, date, boolean, boolean);
REVOKE EXECUTE ON FUNCTION public.sa_public_holidays(date, date) FROM anon, authenticated;
DROP FUNCTION IF EXISTS public.sa_public_holidays(date, date);
DROP FUNCTION IF EXISTS public._easter_sunday(int);
DROP TABLE IF EXISTS public.public_holidays_declared;
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261217160000';
