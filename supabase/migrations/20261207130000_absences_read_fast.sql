-- Faster read rules for absences (7 Dec 2026). Same access as before, checked once per query instead of
-- once per row: reading a company's absences took 3+ seconds (and timed out when busy) because the
-- "own absences" rule re-checked the whole employee list for every row.
--   • Company members (HR etc.) read their company's absences, as before.
--   • A signed-in worker reads their own absences, as before.
-- Undo: supabase/maintenance/undo_20261207130000_absences_read_fast.sql
DROP POLICY IF EXISTS company_members_read_absences ON public.daily_absences;
CREATE POLICY company_members_read_absences ON public.daily_absences FOR SELECT
  USING (company_id IN (SELECT unnest(public.user_company_ids())));

DROP POLICY IF EXISTS employee_read_own_absences ON public.daily_absences;
CREATE POLICY employee_read_own_absences ON public.daily_absences FOR SELECT
  USING (employee_id IN (SELECT e.id FROM public.employees e WHERE e.user_id = (SELECT auth.uid())));
