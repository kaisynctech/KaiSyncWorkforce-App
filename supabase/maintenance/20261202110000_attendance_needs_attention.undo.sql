-- Undo 20261202110000 (Needs attention). Shifts HR made "only for this person" stay (they are normal shifts).
BEGIN;
DROP FUNCTION IF EXISTS public.hr_save_employee_hours(uuid, uuid, text, jsonb);
DROP FUNCTION IF EXISTS public.hr_mark_day_off(uuid, uuid, date, boolean, text);
DROP TABLE IF EXISTS public.attendance_day_marks;
ALTER TABLE public.employee_shift_templates DROP COLUMN IF EXISTS works_saturday, DROP COLUMN IF EXISTS works_sunday;
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261202110000';
COMMIT;
