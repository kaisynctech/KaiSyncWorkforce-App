-- 29 Dec 2026: EMP201 PAYE includes lines typed on payslips that HR confirmed as SARS code 4102.
-- Before: only the payslip's own PAYE line counted, so a PAYE catch-up typed as a deduction was taken from the
-- employee but left out of the EMP201. Undo: 20261229160000_sars_filing_typed_paye_UNDO.sql
CREATE OR REPLACE FUNCTION public.hr_record_sars_filing(p_company_id uuid, p_period_start date, p_period_end date, p_prn text, p_paid_on date, p_amount_paid numeric)
 RETURNS payroll_sars_filings
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_old public.payroll_sars_filings;
  v_new public.payroll_sars_filings;
  v_pending int; v_count int;
  v_paye numeric; v_sdl numeric; v_uif numeric; v_eti numeric;
  v_typed_paye numeric;
  v_codes jsonb := '{}'::jsonb;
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

  SELECT coalesce(cs.payroll_preferences->'sars_codes'->'deductions', '{}'::jsonb) INTO v_codes
  FROM public.company_settings cs WHERE cs.company_id = p_company_id;
  v_codes := coalesce(v_codes, '{}'::jsonb);

  -- Lines typed on payslips that HR confirmed as SARS code 4102 (e.g. PAYE missed last month and deducted now)
  -- are PAYE too. Same line key as the app: lower case, anything not a-z / 0-9 becomes one space, trimmed, 60 chars.
  SELECT coalesce(sum((d->>'amount')::numeric), 0) INTO v_typed_paye
  FROM public.payment_approvals pa
  CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(pa.payslip_lines->'extraDeductions') = 'array'
                                               THEN pa.payslip_lines->'extraDeductions' ELSE '[]'::jsonb END) d
  WHERE pa.company_id = p_company_id AND pa.period_start = p_period_start AND pa.period_end = p_period_end
    AND pa.status IN ('approved', 'paid')
    AND coalesce(d->>'amount', '') ~ '^[0-9]+(\.[0-9]+)?$'
    AND v_codes->>left(btrim(regexp_replace(lower(coalesce(d->>'label', '')), '[^a-z0-9]+', ' ', 'g')), 60) = '4102';
  v_paye := v_paye + v_typed_paye;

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
  SELECT p_company_id, p_period_start, p_period_end, public._payroll_actor_employee(p_company_id), now()
  WHERE NOT EXISTS (SELECT 1 FROM public.payroll_period_locks
                    WHERE company_id = p_company_id AND period_start = p_period_start AND period_end = p_period_end);

  IF auth.uid() IS NOT NULL THEN PERFORM public.write_audit_event(p_company_id,
    CASE WHEN v_old.id IS NULL THEN 'payroll.sars_filing.recorded' ELSE 'payroll.sars_filing.updated' END,
    'payroll_sars_filing', v_new.id::text,
    CASE WHEN v_old.id IS NULL THEN NULL ELSE to_jsonb(v_old) END, to_jsonb(v_new),
    jsonb_build_object('period_start', p_period_start, 'period_end', p_period_end)); END IF;
  RETURN v_new;
END $function$;
