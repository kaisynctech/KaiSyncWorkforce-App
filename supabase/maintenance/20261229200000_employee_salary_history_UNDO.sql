-- UNDO for 20261229200000_employee_salary_history.sql
-- WARNING: this deletes ALL salary history rows (the table was empty before the change). Only run it if the change must be removed.
DROP TRIGGER IF EXISTS trg_employee_salary_history ON public.employees;
DROP FUNCTION IF EXISTS public.trg_fn_employee_salary_history();
DROP FUNCTION IF EXISTS public.hr_update_salary_history(uuid, date, text);
DELETE FROM public.employee_salary_history;
ALTER TABLE public.employee_salary_history DROP CONSTRAINT IF EXISTS employee_salary_history_kind_check;
ALTER TABLE public.employee_salary_history
  DROP COLUMN IF EXISTS pay_by_hour, DROP COLUMN IF EXISTS pay_basis, DROP COLUMN IF EXISTS kind, DROP COLUMN IF EXISTS changed_by,
  DROP COLUMN IF EXISTS changed_by_name, DROP COLUMN IF EXISTS updated_at, DROP COLUMN IF EXISTS updated_by;
GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON public.employee_salary_history TO anon, authenticated;
CREATE POLICY salary_history_insert ON public.employee_salary_history FOR INSERT
  WITH CHECK ((company_id = ANY (public.user_company_ids())) AND (public.get_my_role(company_id) = ANY (ARRAY['owner'::text, 'hr'::text])));
