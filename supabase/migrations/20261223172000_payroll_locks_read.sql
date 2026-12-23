-- Fix (23 Dec 2026): payroll_period_locks had row-level security on but no policy, so the payroll page could never
-- read a lock (every month always showed "Open" and the Lock / Unlock button never changed) while the server did
-- see locks and refused edits. HR (or above) can now read their own company's locks. Writes stay with the
-- hr_lock_payroll_period / hr_unlock_payroll_period / hr_record_sars_filing functions only.
-- Undo: maintenance/undo_20261223172000_payroll_locks_read.sql

DROP POLICY IF EXISTS payroll_period_locks_hr_read ON public.payroll_period_locks;
CREATE POLICY payroll_period_locks_hr_read ON public.payroll_period_locks FOR SELECT TO authenticated
  USING (company_id = ANY (public.user_company_ids()) AND public.role_is_hr_or_above(public.get_my_role(company_id)));

-- Nobody writes the table directly (row-level security already blocked it; this makes it explicit).
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.payroll_period_locks FROM anon, authenticated;
REVOKE SELECT ON public.payroll_period_locks FROM anon;
GRANT SELECT ON public.payroll_period_locks TO authenticated;
