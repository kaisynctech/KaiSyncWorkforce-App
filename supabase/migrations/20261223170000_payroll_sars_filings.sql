-- Payroll › SARS (23 Dec 2026)
-- 1. payroll_sars_filings: a record that a month's EMP201 was filed and paid (PRN, date, amount) with the
--    PAYE / SDL / UIF / ETI totals it was filed with, so later changes show as corrections.
-- 2. hr_record_sars_filing / hr_remove_sars_filing: HR records or removes a filing (audited). Recording also locks
--    the month's payroll.
-- 3. FIX: hr_lock_payroll_period / hr_unlock_payroll_period did not check who called them; any signed-in user could
--    lock or unlock any company's payroll month. They now require HR (or above) in that company, and are audited.
-- Undo: maintenance/undo_20261223170000_payroll_sars_filings.sql

-- ── 1. Filings ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.payroll_sars_filings (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  period_start  date NOT NULL,
  period_end    date NOT NULL,
  prn           text NOT NULL CHECK (length(btrim(prn)) BETWEEN 5 AND 40),
  paid_on       date NOT NULL,
  amount_paid   numeric(14,2) NOT NULL CHECK (amount_paid >= 0),
  paye          numeric(14,2) NOT NULL DEFAULT 0,
  sdl           numeric(14,2) NOT NULL DEFAULT 0,
  uif           numeric(14,2) NOT NULL DEFAULT 0,
  eti           numeric(14,2) NOT NULL DEFAULT 0,
  total_due     numeric(14,2) NOT NULL DEFAULT 0,
  payslip_count integer NOT NULL DEFAULT 0,
  recorded_by   uuid,
  recorded_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payroll_sars_filings_period CHECK (period_end >= period_start),
  CONSTRAINT payroll_sars_filings_one_per_month UNIQUE (company_id, period_start)
);

ALTER TABLE public.payroll_sars_filings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS payroll_sars_filings_hr_read ON public.payroll_sars_filings;
CREATE POLICY payroll_sars_filings_hr_read ON public.payroll_sars_filings FOR SELECT TO authenticated
  USING (company_id = ANY (public.user_company_ids()) AND public.role_is_hr_or_above(public.get_my_role(company_id)));
REVOKE ALL ON public.payroll_sars_filings FROM anon, authenticated;
GRANT SELECT ON public.payroll_sars_filings TO authenticated;

-- Who may run payroll actions for a company: HR or above in it, or the server (service role).
CREATE OR REPLACE FUNCTION public._payroll_hr_allowed(p_company_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce(auth.role(), '') = 'service_role'
      OR (p_company_id = ANY (public.user_company_ids()) AND public.role_is_hr_or_above(public.get_my_role(p_company_id)))
$$;
REVOKE ALL ON FUNCTION public._payroll_hr_allowed(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._payroll_hr_allowed(uuid) TO authenticated, service_role;

-- ── 2. Record / remove a filing ──────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.hr_record_sars_filing(
  p_company_id uuid, p_period_start date, p_period_end date, p_prn text, p_paid_on date, p_amount_paid numeric)
RETURNS public.payroll_sars_filings
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_old public.payroll_sars_filings;
  v_new public.payroll_sars_filings;
  v_pending int; v_count int;
  v_paye numeric; v_sdl numeric; v_uif numeric; v_eti numeric;
BEGIN
  IF NOT public._payroll_hr_allowed(p_company_id) THEN RAISE EXCEPTION 'NOT_ALLOWED' USING ERRCODE = '42501'; END IF;
  IF p_period_start IS NULL OR p_period_end IS NULL OR p_period_end < p_period_start THEN RAISE EXCEPTION 'BAD_PERIOD'; END IF;
  IF p_prn IS NULL OR length(btrim(p_prn)) NOT BETWEEN 5 AND 40 THEN RAISE EXCEPTION 'BAD_PRN'; END IF;
  IF p_paid_on IS NULL OR p_paid_on > current_date + 1 THEN RAISE EXCEPTION 'BAD_DATE'; END IF;
  IF p_amount_paid IS NULL OR p_amount_paid < 0 THEN RAISE EXCEPTION 'BAD_AMOUNT'; END IF;

  -- Every payslip of the month must be decided first, so the filed amounts can't change underneath.
  SELECT count(*) FILTER (WHERE status = 'pending'),
         count(*) FILTER (WHERE status IN ('approved', 'paid')),
         coalesce(sum(paye_amount)  FILTER (WHERE status IN ('approved', 'paid')), 0),
         coalesce(sum(sdl_amount)   FILTER (WHERE status IN ('approved', 'paid')), 0),
         coalesce(sum(coalesce(uif_employee, 0) + coalesce(uif_employer, 0)) FILTER (WHERE status IN ('approved', 'paid')), 0),
         coalesce(sum(eti_amount)   FILTER (WHERE status IN ('approved', 'paid')), 0)
    INTO v_pending, v_count, v_paye, v_sdl, v_uif, v_eti
  FROM public.payment_approvals
  WHERE company_id = p_company_id AND period_start = p_period_start AND period_end = p_period_end;
  IF v_pending > 0 THEN RAISE EXCEPTION 'PENDING_PAYSLIPS' USING DETAIL = v_pending::text; END IF;
  IF v_count = 0 THEN RAISE EXCEPTION 'NO_PAYSLIPS'; END IF;

  SELECT * INTO v_old FROM public.payroll_sars_filings WHERE company_id = p_company_id AND period_start = p_period_start;

  INSERT INTO public.payroll_sars_filings AS f
    (company_id, period_start, period_end, prn, paid_on, amount_paid, paye, sdl, uif, eti, total_due, payslip_count, recorded_by, recorded_at)
  VALUES (p_company_id, p_period_start, p_period_end, btrim(p_prn), p_paid_on, round(p_amount_paid, 2),
          round(v_paye, 2), round(v_sdl, 2), round(v_uif, 2), round(v_eti, 2),
          round(greatest(0, v_paye + v_sdl + v_uif - v_eti), 2), v_count, auth.uid(), now())
  ON CONFLICT (company_id, period_start) DO UPDATE SET
    period_end = EXCLUDED.period_end, prn = EXCLUDED.prn, paid_on = EXCLUDED.paid_on, amount_paid = EXCLUDED.amount_paid,
    paye = EXCLUDED.paye, sdl = EXCLUDED.sdl, uif = EXCLUDED.uif, eti = EXCLUDED.eti, total_due = EXCLUDED.total_due,
    payslip_count = EXCLUDED.payslip_count, recorded_by = EXCLUDED.recorded_by, recorded_at = EXCLUDED.recorded_at
  RETURNING * INTO v_new;

  -- Filed: lock the month's payroll.
  INSERT INTO public.payroll_period_locks (company_id, period_start, period_end, locked_by, locked_at)
  SELECT p_company_id, p_period_start, p_period_end, auth.uid(), now()
  WHERE NOT EXISTS (SELECT 1 FROM public.payroll_period_locks
                    WHERE company_id = p_company_id AND period_start = p_period_start AND period_end = p_period_end);

  IF auth.uid() IS NOT NULL THEN PERFORM public.write_audit_event(p_company_id,
    CASE WHEN v_old.id IS NULL THEN 'payroll.sars_filing.recorded' ELSE 'payroll.sars_filing.updated' END,
    'payroll_sars_filing', v_new.id::text,
    CASE WHEN v_old.id IS NULL THEN NULL ELSE to_jsonb(v_old) END, to_jsonb(v_new),
    jsonb_build_object('period_start', p_period_start, 'period_end', p_period_end)); END IF;
  RETURN v_new;
END $$;
REVOKE ALL ON FUNCTION public.hr_record_sars_filing(uuid, date, date, text, date, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hr_record_sars_filing(uuid, date, date, text, date, numeric) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.hr_remove_sars_filing(p_company_id uuid, p_period_start date, p_reason text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_old public.payroll_sars_filings;
BEGIN
  IF NOT public._payroll_hr_allowed(p_company_id) THEN RAISE EXCEPTION 'NOT_ALLOWED' USING ERRCODE = '42501'; END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) < 3 THEN RAISE EXCEPTION 'REASON_REQUIRED'; END IF;
  DELETE FROM public.payroll_sars_filings WHERE company_id = p_company_id AND period_start = p_period_start
  RETURNING * INTO v_old;
  IF v_old.id IS NULL THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF auth.uid() IS NOT NULL THEN PERFORM public.write_audit_event(p_company_id, 'payroll.sars_filing.removed', 'payroll_sars_filing', v_old.id::text,
    to_jsonb(v_old), NULL, jsonb_build_object('reason', btrim(p_reason))); END IF;
END $$;
REVOKE ALL ON FUNCTION public.hr_remove_sars_filing(uuid, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hr_remove_sars_filing(uuid, date, text) TO authenticated, service_role;

-- ── 3. Lock / unlock: HR only, audited (FIX) ─────────────────────────────────
CREATE OR REPLACE FUNCTION public.hr_lock_payroll_period(p_company_id uuid, p_period_start date, p_period_end date)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_n int;
BEGIN
  IF NOT public._payroll_hr_allowed(p_company_id) THEN RAISE EXCEPTION 'NOT_ALLOWED' USING ERRCODE = '42501'; END IF;
  INSERT INTO payroll_period_locks (company_id, period_start, period_end, locked_by, locked_at)
  SELECT p_company_id, p_period_start, p_period_end, auth.uid(), now()
  WHERE NOT EXISTS (
    SELECT 1 FROM payroll_period_locks
    WHERE company_id = p_company_id AND period_start = p_period_start AND period_end = p_period_end
  );
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n > 0 AND auth.uid() IS NOT NULL THEN
    PERFORM public.write_audit_event(p_company_id, 'payroll.period.locked', 'payroll_period', p_period_start::text,
      NULL, jsonb_build_object('period_start', p_period_start, 'period_end', p_period_end), '{}'::jsonb);
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.hr_unlock_payroll_period(p_company_id uuid, p_period_start date, p_period_end date)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_n int;
BEGIN
  IF NOT public._payroll_hr_allowed(p_company_id) THEN RAISE EXCEPTION 'NOT_ALLOWED' USING ERRCODE = '42501'; END IF;
  DELETE FROM payroll_period_locks
  WHERE company_id = p_company_id AND period_start = p_period_start AND period_end = p_period_end;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n > 0 AND auth.uid() IS NOT NULL THEN
    PERFORM public.write_audit_event(p_company_id, 'payroll.period.unlocked', 'payroll_period', p_period_start::text,
      jsonb_build_object('period_start', p_period_start, 'period_end', p_period_end), NULL,
      jsonb_build_object('sars_filed', EXISTS (SELECT 1 FROM public.payroll_sars_filings f
                                              WHERE f.company_id = p_company_id AND f.period_start = p_period_start)));
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.hr_lock_payroll_period(uuid, date, date) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.hr_unlock_payroll_period(uuid, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hr_lock_payroll_period(uuid, date, date) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.hr_unlock_payroll_period(uuid, date, date) TO authenticated, service_role;
