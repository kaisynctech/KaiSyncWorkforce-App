-- Undo 20261230130000_employee_benefits.sql. Deletes all recorded benefits and the benefits saved on payslips.
DROP TRIGGER IF EXISTS trg_employee_benefits_audit ON public.employee_benefits;
DROP FUNCTION IF EXISTS public._employee_benefits_audit();
DROP TABLE IF EXISTS public.employee_benefits;
ALTER TABLE public.payment_approvals DROP COLUMN IF EXISTS benefits;
