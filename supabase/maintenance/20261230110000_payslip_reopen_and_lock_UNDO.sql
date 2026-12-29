-- UNDO for 20261230110000_payslip_reopen_and_lock.sql: removes the lock on approved payslips and Reopen for correction.
-- Reopens already done stay in the payslips' history and the audit log.
DROP TRIGGER IF EXISTS trg_payslip_locked_guard ON public.payment_approvals;
DROP FUNCTION IF EXISTS public._payslip_locked_guard();
DROP FUNCTION IF EXISTS public.hr_reopen_payslip(uuid, text, boolean, boolean);
DROP FUNCTION IF EXISTS public.hr_payslip_reopen_check(uuid);
