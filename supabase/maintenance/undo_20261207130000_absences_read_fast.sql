-- Undo 20261207130000: the absences read rules exactly as they were before.
BEGIN;
DROP POLICY IF EXISTS company_members_read_absences ON public.daily_absences;
CREATE POLICY company_members_read_absences ON public.daily_absences FOR SELECT
  USING (company_id = ANY (public.user_company_ids()));
DROP POLICY IF EXISTS employee_read_own_absences ON public.daily_absences;
CREATE POLICY employee_read_own_absences ON public.daily_absences FOR SELECT
  USING (employee_id IN (SELECT employees.id FROM public.employees WHERE employees.company_id = daily_absences.company_id));
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261207130000';
COMMIT;
