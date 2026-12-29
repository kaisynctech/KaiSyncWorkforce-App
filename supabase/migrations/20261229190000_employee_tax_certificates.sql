-- 29 Dec 2026: employees see their own IRP5 / IT3(a) certificates once released (after SARS accepted the EMP501,
-- or early for a leaver). Same access check as employee_get_payslips, so it works for code sign-ins too.
-- Only issued (not cancelled) and released certificates of that person are returned.
-- Undo: supabase/maintenance/20261229190000_employee_tax_certificates_UNDO.sql
CREATE OR REPLACE FUNCTION public.employee_get_tax_certificates(p_company_id uuid, p_employee_id uuid, p_session_token text DEFAULT NULL)
RETURNS json LANGUAGE plpgsql SECURITY DEFINER SET search_path = public SET row_security = off AS $$
BEGIN
  PERFORM public._assert_worker_access(p_company_id, p_employee_id, p_session_token);
  RETURN (
    SELECT coalesce(json_agg(json_build_object(
      'id', c.id, 'certificate_number', c.certificate_number, 'cert_type', c.cert_type, 'reason_code', c.reason_code,
      'tax_year', c.tax_year, 'period_from', c.period_from, 'period_to', c.period_to, 'codes', c.codes,
      'person', c.person, 'employer', c.employer, 'released_at', c.released_at) ORDER BY c.tax_year DESC, c.issued_at DESC), '[]'::json)
    FROM public.payroll_certificates c
    WHERE c.company_id = p_company_id AND c.employee_id = p_employee_id AND c.status = 'issued' AND c.released_at IS NOT NULL
  );
END $$;
REVOKE ALL ON FUNCTION public.employee_get_tax_certificates(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.employee_get_tax_certificates(uuid, uuid, text) TO anon, authenticated, service_role;
