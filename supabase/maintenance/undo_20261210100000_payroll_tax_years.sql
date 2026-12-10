-- UNDO for 20261210100000_payroll_tax_years: removes SARS figures by tax year, employer costs on payslips,
-- and the ETI exclusions on employees. Payslip amounts (gross, deductions, net) are not touched.
BEGIN;
DROP FUNCTION IF EXISTS public.hr_refresh_employer_costs(uuid);
DROP FUNCTION IF EXISTS public.hr_set_employee_eti(uuid, boolean, boolean);
DROP TRIGGER IF EXISTS trg_payslip_employer_costs ON public.payment_approvals;
DROP FUNCTION IF EXISTS public._payslip_employer_costs();
DROP FUNCTION IF EXISTS public._eti_amount(jsonb, date, numeric, int);
DROP FUNCTION IF EXISTS public._sa_id_birth_date(text, date);
DROP FUNCTION IF EXISTS public._sa_id_valid(text);
DROP FUNCTION IF EXISTS public._tax_year_for(date);
ALTER TABLE public.payment_approvals
  DROP COLUMN IF EXISTS tax_year, DROP COLUMN IF EXISTS paye_amount, DROP COLUMN IF EXISTS uif_employee,
  DROP COLUMN IF EXISTS uif_employer, DROP COLUMN IF EXISTS sdl_amount, DROP COLUMN IF EXISTS eti_amount,
  DROP COLUMN IF EXISTS eti_month, DROP COLUMN IF EXISTS eti_note, DROP COLUMN IF EXISTS below_min_wage;
ALTER TABLE public.employees DROP COLUMN IF EXISTS eti_connected_person, DROP COLUMN IF EXISTS eti_domestic_worker;
DROP TABLE IF EXISTS public.payroll_tax_years;
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261210100000';
COMMIT;
