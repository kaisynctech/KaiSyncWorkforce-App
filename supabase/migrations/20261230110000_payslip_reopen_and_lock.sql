-- Approved payslips: locked in the database, and "Reopen for correction" (30 Dec 2026).
-- * An approved / paid payslip can't be changed, rejected or deleted, except: releasing it to the employee
--   (shared_with_employee false -> true), adding to its own history (audit_log), approved -> paid, paid_at, notes.
-- * hr_reopen_payslip: HR / owner, reason required. Refused when the pay period is locked or an IRP5 for that person
--   and tax year is issued. If the month's EMP201 is recorded, HR must confirm a corrected EMP201 will be submitted.
--   The payslip goes back to pending, is hidden from the employee, gets a new version, and the reopen is written to
--   the payslip's history and the audit log. Claims / commission on it go back to unpaid (existing rule).
-- Undo: 20261230110000_payslip_reopen_and_lock_UNDO.sql

CREATE OR REPLACE FUNCTION public._payslip_locked_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_new jsonb; v_old jsonb;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('approved', 'paid') AND EXISTS (SELECT 1 FROM public.companies c WHERE c.id = OLD.company_id) THEN
      RAISE EXCEPTION 'PAYSLIP_LOCKED: an approved payslip can''t be deleted' USING ERRCODE = 'P0001';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status NOT IN ('approved', 'paid') THEN RETURN NEW; END IF;
  -- Reopen for correction (set by hr_reopen_payslip for this payslip only, in this transaction).
  IF current_setting('kaisync.payslip_reopen', true) = OLD.id::text THEN RETURN NEW; END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (OLD.status = 'approved' AND NEW.status = 'paid') THEN
    RAISE EXCEPTION 'PAYSLIP_LOCKED: an approved payslip can''t change status. Use Reopen for correction.' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.shared_with_employee AND NOT NEW.shared_with_employee THEN
    RAISE EXCEPTION 'PAYSLIP_LOCKED: use Reopen for correction to hide a released payslip' USING ERRCODE = 'P0001';
  END IF;
  v_new := to_jsonb(NEW) - ARRAY['status', 'shared_with_employee', 'audit_log', 'paid_at', 'notes'];
  v_old := to_jsonb(OLD) - ARRAY['status', 'shared_with_employee', 'audit_log', 'paid_at', 'notes'];
  IF v_new IS DISTINCT FROM v_old THEN
    RAISE EXCEPTION 'PAYSLIP_LOCKED: an approved payslip can''t be changed. Use Reopen for correction.' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_payslip_locked_guard ON public.payment_approvals;
CREATE TRIGGER trg_payslip_locked_guard BEFORE UPDATE OR DELETE ON public.payment_approvals
  FOR EACH ROW EXECUTE FUNCTION public._payslip_locked_guard();

-- What stands in the way of reopening (for the screen, before asking for the reason).
CREATE OR REPLACE FUNCTION public.hr_payslip_reopen_check(p_payslip_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE p public.payment_approvals;
BEGIN
  SELECT * INTO p FROM public.payment_approvals WHERE id = p_payslip_id;
  IF p.id IS NULL OR NOT public._payroll_hr_allowed(p.company_id) THEN RAISE EXCEPTION 'NOT_ALLOWED' USING ERRCODE = '42501'; END IF;
  RETURN jsonb_build_object(
    'status', p.status,
    'released', p.shared_with_employee,
    'period_locked', EXISTS (SELECT 1 FROM public.payroll_period_locks l WHERE l.company_id = p.company_id AND l.period_start <= p.period_end AND l.period_end >= p.period_start),
    'certificate', (SELECT c.certificate_number FROM public.payroll_certificates c WHERE c.company_id = p.company_id AND c.employee_id = p.employee_id AND c.tax_year = p.tax_year AND c.status = 'issued' LIMIT 1),
    'emp201_recorded', EXISTS (SELECT 1 FROM public.payroll_sars_filings f WHERE f.company_id = p.company_id AND f.period_start = date_trunc('month', p.period_start)::date),
    'xero', EXISTS (SELECT 1 FROM public.xero_journal_links x WHERE x.payment_approval_id = p.id));
END $$;
REVOKE ALL ON FUNCTION public.hr_payslip_reopen_check(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hr_payslip_reopen_check(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.hr_reopen_payslip(p_payslip_id uuid, p_reason text, p_emp201_will_correct boolean, p_money_paid boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE p public.payment_approvals; v_reason text := left(btrim(coalesce(p_reason, '')), 500); v_check jsonb; v_who text;
BEGIN
  SELECT * INTO p FROM public.payment_approvals WHERE id = p_payslip_id FOR UPDATE;
  IF p.id IS NULL OR NOT public._payroll_hr_allowed(p.company_id) THEN RAISE EXCEPTION 'NOT_ALLOWED' USING ERRCODE = '42501'; END IF;
  IF p.status NOT IN ('approved', 'paid') THEN RAISE EXCEPTION 'NOT_APPROVED'; END IF;
  IF length(v_reason) < 5 THEN RAISE EXCEPTION 'REASON_REQUIRED'; END IF;
  v_check := public.hr_payslip_reopen_check(p.id);
  IF (v_check->>'period_locked')::boolean THEN RAISE EXCEPTION 'PERIOD_LOCKED'; END IF;
  IF v_check->>'certificate' IS NOT NULL THEN RAISE EXCEPTION 'CERTIFICATE_ISSUED: %', v_check->>'certificate'; END IF;
  IF (v_check->>'emp201_recorded')::boolean AND NOT coalesce(p_emp201_will_correct, false) THEN RAISE EXCEPTION 'EMP201_RECORDED'; END IF;
  v_who := public._actor_name(p.company_id);

  PERFORM set_config('kaisync.payslip_reopen', p.id::text, true);
  UPDATE public.payment_approvals
     SET status = 'pending', shared_with_employee = false, version = coalesce(version, 1) + 1,
         audit_log = coalesce(audit_log, '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
           'at', to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'action', 'reopened',
           'by', v_who, 'detail', 'Reopened for correction: ' || v_reason
             || CASE WHEN (v_check->>'emp201_recorded')::boolean THEN ' (EMP201 for this month to be corrected)' ELSE '' END))
   WHERE id = p.id;
  PERFORM set_config('kaisync.payslip_reopen', '', true);

  PERFORM public.write_audit_event(p.company_id, 'payment.reopened', 'payment_approval', p.id::text,
    jsonb_build_object('status', p.status, 'released', p.shared_with_employee, 'gross_pay', p.gross_pay, 'net_pay', p.net_pay, 'version', coalesce(p.version, 1)),
    jsonb_build_object('status', 'pending', 'released', false, 'version', coalesce(p.version, 1) + 1),
    jsonb_build_object('reason', v_reason, 'employee_id', p.employee_id, 'period_start', p.period_start,
      'emp201_recorded', (v_check->>'emp201_recorded')::boolean, 'xero', (v_check->>'xero')::boolean, 'money_paid', p_money_paid));
END $$;
REVOKE ALL ON FUNCTION public.hr_reopen_payslip(uuid, text, boolean, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hr_reopen_payslip(uuid, text, boolean, boolean) TO authenticated, service_role;
