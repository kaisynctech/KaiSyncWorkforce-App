-- Undo of 20261223172000_payroll_locks_read.sql: no read policy again, and the table grants as they were.
DROP POLICY IF EXISTS payroll_period_locks_hr_read ON public.payroll_period_locks;
GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.payroll_period_locks TO anon, authenticated;
