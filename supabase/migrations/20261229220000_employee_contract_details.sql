-- Contract details (29 Dec 2026): fixed-term contract end date and the reason for the fixed term (LRA s198B),
-- probation end date, and the notice period in weeks (empty = the BCEA s37 minimum, worked out by KaiSync).
-- Saved from the employee edit screen by HR or above (existing employees_update rule).
-- Undo: 20261229220000_employee_contract_details_UNDO.sql

ALTER TABLE public.employees
  ADD COLUMN IF NOT EXISTS contract_end_date date,
  ADD COLUMN IF NOT EXISTS fixed_term_reason text,
  ADD COLUMN IF NOT EXISTS probation_end_date date,
  ADD COLUMN IF NOT EXISTS notice_weeks smallint;
ALTER TABLE public.employees DROP CONSTRAINT IF EXISTS employees_notice_weeks_check;
ALTER TABLE public.employees ADD CONSTRAINT employees_notice_weeks_check CHECK (notice_weeks IS NULL OR notice_weeks BETWEEN 1 AND 52);
ALTER TABLE public.employees DROP CONSTRAINT IF EXISTS employees_fixed_term_reason_check;
ALTER TABLE public.employees ADD CONSTRAINT employees_fixed_term_reason_check CHECK (fixed_term_reason IS NULL OR length(fixed_term_reason) <= 300);

GRANT UPDATE (contract_end_date, fixed_term_reason, probation_end_date, notice_weeks) ON public.employees TO authenticated;
