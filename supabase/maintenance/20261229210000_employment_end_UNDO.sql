-- UNDO for 20261229210000_employment_end.sql
-- WARNING: deletes the employment history and the stored reasons / notes. Last days (termination_date) and active status are kept.
DROP FUNCTION IF EXISTS public.hr_reactivate_employee(uuid, uuid, date, text);
DROP FUNCTION IF EXISTS public.hr_end_employment(uuid, uuid, date, integer, text);
DROP FUNCTION IF EXISTS public._actor_name(uuid);
DROP TABLE IF EXISTS public.employee_employment_events;
ALTER TABLE public.employees DROP CONSTRAINT IF EXISTS employees_termination_reason_check;
ALTER TABLE public.employees DROP COLUMN IF EXISTS termination_reason, DROP COLUMN IF EXISTS termination_note;
