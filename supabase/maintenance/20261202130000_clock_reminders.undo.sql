-- Undo 20261202130000 (clock reminders). Shifts already closed at midnight keep their 0-hour clock-out; fix any
-- still waiting with Attendance → Correct before running this. Then delete the clock_reminders edge function.
BEGIN;
SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname IN ('clock-reminders', 'clock-close-forgotten');
DROP FUNCTION IF EXISTS public.clock_reminders_kick();
DROP FUNCTION IF EXISTS public.clock_reminders_secret_ok(text);
DROP FUNCTION IF EXISTS public.clock_reminders_due();
DROP FUNCTION IF EXISTS public.clock_reminder_result(bigint, int, text[]);
DROP FUNCTION IF EXISTS public.clock_close_forgotten_shifts();
DROP FUNCTION IF EXISTS public.hr_save_reminder_settings(uuid, boolean, int, int, int, int, boolean);
DROP FUNCTION IF EXISTS public.hr_reminder_status(uuid);
DROP FUNCTION IF EXISTS public.hr_approve_finish_time(uuid, text);
DROP FUNCTION IF EXISTS public.employee_give_finish_time(uuid, uuid, text, uuid, text, text);
DROP FUNCTION IF EXISTS public.employee_finish_question(uuid, uuid, text);
DROP FUNCTION IF EXISTS public.employee_still_working(uuid, uuid, text);
DROP FUNCTION IF EXISTS public.employee_push_status(uuid, uuid, text, text);
DROP FUNCTION IF EXISTS public.employee_save_push(uuid, uuid, text, text, text, text, text);
DROP FUNCTION IF EXISTS public.push_public_key();
DROP FUNCTION IF EXISTS public._shift_hours_on(uuid, date);
DROP FUNCTION IF EXISTS public._company_tz(uuid);
DROP TABLE IF EXISTS public.push_vapid, public.attendance_approvals, public.clock_still_working,
  public.clock_reminders_sent, public.push_subscriptions, public.clock_reminder_settings;
DELETE FROM vault.secrets WHERE name = 'clock_reminders_secret';
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261202130000';
COMMIT;
