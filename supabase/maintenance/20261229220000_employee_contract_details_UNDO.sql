-- UNDO for 20261229220000_employee_contract_details.sql (removes the contract end date, fixed-term reason, probation end and notice period).
REVOKE UPDATE (contract_end_date, fixed_term_reason, probation_end_date, notice_weeks) ON public.employees FROM authenticated;
ALTER TABLE public.employees DROP CONSTRAINT IF EXISTS employees_notice_weeks_check;
ALTER TABLE public.employees DROP CONSTRAINT IF EXISTS employees_fixed_term_reason_check;
ALTER TABLE public.employees DROP COLUMN IF EXISTS contract_end_date, DROP COLUMN IF EXISTS fixed_term_reason, DROP COLUMN IF EXISTS probation_end_date, DROP COLUMN IF EXISTS notice_weeks;
