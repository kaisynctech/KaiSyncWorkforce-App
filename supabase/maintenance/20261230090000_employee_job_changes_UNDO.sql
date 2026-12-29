-- UNDO for 20261230090000_employee_job_changes.sql. WARNING: deletes the recorded transfers / job changes.
DROP TRIGGER IF EXISTS trg_employee_job_changes ON public.employees;
DROP FUNCTION IF EXISTS public.trg_fn_employee_job_changes();
DROP FUNCTION IF EXISTS public.hr_update_job_change(uuid, date, text);
DROP TABLE IF EXISTS public.employee_job_changes;
