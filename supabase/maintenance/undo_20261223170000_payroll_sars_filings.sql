-- Undo of 20261223170000_payroll_sars_filings.sql: removes the SARS filings table and its functions, and puts the
-- lock / unlock functions back exactly as they were (no permission check). Locks that exist stay.
DROP FUNCTION IF EXISTS public.hr_record_sars_filing(uuid, date, date, text, date, numeric);
DROP FUNCTION IF EXISTS public.hr_remove_sars_filing(uuid, date, text);
DROP TABLE IF EXISTS public.payroll_sars_filings;

CREATE OR REPLACE FUNCTION public.hr_lock_payroll_period(p_company_id uuid, p_period_start date, p_period_end date)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  INSERT INTO payroll_period_locks (company_id, period_start, period_end, locked_by, locked_at)
  SELECT p_company_id, p_period_start, p_period_end, auth.uid(), now()
  WHERE NOT EXISTS (
    SELECT 1 FROM payroll_period_locks
    WHERE company_id   = p_company_id
      AND period_start = p_period_start
      AND period_end   = p_period_end
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.hr_unlock_payroll_period(p_company_id uuid, p_period_start date, p_period_end date)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  DELETE FROM payroll_period_locks
  WHERE company_id   = p_company_id
    AND period_start = p_period_start
    AND period_end   = p_period_end;
END;
$function$;
REVOKE ALL ON FUNCTION public.hr_lock_payroll_period(uuid, date, date) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.hr_unlock_payroll_period(uuid, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hr_lock_payroll_period(uuid, date, date) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.hr_unlock_payroll_period(uuid, date, date) TO authenticated, service_role;

DROP FUNCTION IF EXISTS public._payroll_hr_allowed(uuid);
