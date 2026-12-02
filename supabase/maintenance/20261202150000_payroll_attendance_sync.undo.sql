-- Undo 20261202150000 (payroll follows attendance).
BEGIN;
DROP FUNCTION IF EXISTS public.payroll_attendance_changes(uuid, date);
DROP TRIGGER IF EXISTS trg_time_punch_touched ON public.time_punches;
DROP FUNCTION IF EXISTS public._trg_time_punch_touched();
ALTER TABLE public.time_punches DROP COLUMN IF EXISTS updated_at;
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261202150000';
COMMIT;
