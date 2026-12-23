-- Claims and commission on a payslip can't also be marked paid separately – 23 Dec 2026.
-- Follows 20261223150000_payroll_pay_items.sql. A claim linked to a payslip that still counts (not rejected), or
-- commission on a pending payslip, is paid with the salary; marking it paid on the claims / commission screens
-- would pay it twice, so it is refused with ON_PAYSLIP. Only the two marked blocks change.
-- Undo: maintenance/undo_20261223151000_claims_commission_payslip_guard.sql

BEGIN;

CREATE OR REPLACE FUNCTION public.claims_mark_paid(p_claim_ids uuid[], p_paid_on date, p_method text DEFAULT 'eft'::text, p_reference text DEFAULT NULL::text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE c public.staff_claims%ROWTYPE; v_n int := 0; v_me uuid; v_name text;
BEGIN
  FOR c IN SELECT * FROM public.staff_claims WHERE id = ANY (p_claim_ids) FOR UPDATE LOOP
    IF NOT (c.company_id = ANY (public.user_company_ids())) OR NOT public.role_is_hr_or_above(public.get_my_role(c.company_id)) THEN
      RAISE EXCEPTION 'NOT_ALLOWED';
    END IF;
    IF c.status <> 'approved' THEN CONTINUE; END IF;
    -- NEW (23 Dec 2026): on a payslip that still counts, it is paid with the salary.
    IF c.payment_approval_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.payment_approvals pa WHERE pa.id = c.payment_approval_id AND pa.status <> 'rejected') THEN
      RAISE EXCEPTION 'ON_PAYSLIP';
    END IF;
    v_me := public._my_employee_id(c.company_id);
    IF v_me = c.employee_id AND public.get_my_role(c.company_id) IS DISTINCT FROM 'owner' THEN RAISE EXCEPTION 'OWN_CLAIM'; END IF;
    UPDATE public.staff_claims SET status = 'paid', paid_at = coalesce(p_paid_on, (now() AT TIME ZONE 'Africa/Johannesburg')::date),
      payment_reference = nullif(trim(coalesce(p_reference, '')), ''), updated_at = now() WHERE id = c.id;
    IF c.amount > 0 THEN
      SELECT nullif(btrim(concat_ws(' ', name, surname)), '') INTO v_name FROM public.employees WHERE id = c.employee_id;
      INSERT INTO public.finance_transactions (company_id, transaction_type, direction, source_table, source_id, reference_number,
        amount, vat_amount, total_amount, transaction_date, payment_method, notes, created_by)
      VALUES (c.company_id, 'expense', 'outgoing', 'staff_claims', c.id, nullif(trim(coalesce(p_reference, '')), ''),
        c.amount, 0, c.amount, coalesce(p_paid_on, (now() AT TIME ZONE 'Africa/Johannesburg')::date), coalesce(nullif(p_method, ''), 'eft'),
        'Staff claim · ' || coalesce(v_name, 'staff') || ' · ' || c.kind, v_me);
    END IF;
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END $function$;

CREATE OR REPLACE FUNCTION public.commission_mark_paid(p_ids uuid[], p_paid_on date, p_method text DEFAULT 'eft'::text, p_reference text DEFAULT NULL::text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE c public.commissions%ROWTYPE; v_n int := 0; v_me uuid; v_due numeric; v_name text; v_qnum text; v_pay uuid;
        v_on date := coalesce(p_paid_on, (now() AT TIME ZONE 'Africa/Johannesburg')::date);
        v_ref text := nullif(trim(coalesce(p_reference, '')), ''); v_method text := coalesce(nullif(p_method, ''), 'eft');
BEGIN
  FOR c IN SELECT * FROM public.commissions WHERE id = ANY (p_ids) FOR UPDATE LOOP
    IF NOT (c.company_id = ANY (public.user_company_ids())) OR NOT public.role_is_hr_or_above(public.get_my_role(c.company_id)) THEN
      RAISE EXCEPTION 'NOT_ALLOWED';
    END IF;
    -- NEW (23 Dec 2026): on a pending payslip, it is paid with the salary (with PAYE).
    IF EXISTS (SELECT 1 FROM public.payment_approvals pa, jsonb_array_elements(
                 CASE WHEN jsonb_typeof(pa.pay_items->'commission') = 'array' THEN pa.pay_items->'commission' ELSE '[]'::jsonb END) x
                WHERE pa.company_id = c.company_id AND pa.employee_id = c.employee_id AND pa.status = 'pending'
                  AND x->>'commission_id' = c.id::text) THEN
      RAISE EXCEPTION 'ON_PAYSLIP';
    END IF;
    v_me := public._my_employee_id(c.company_id);
    IF v_me = c.employee_id AND public.get_my_role(c.company_id) IS DISTINCT FROM 'owner' THEN RAISE EXCEPTION 'OWN_COMMISSION'; END IF;
    SELECT t.to_pay, t.rep_name, t.quote_number INTO v_due, v_name, v_qnum
      FROM public._commission_rows(c.company_id, c.employee_id) t WHERE t.id = c.id;
    IF coalesce(v_due, 0) <= 0 THEN CONTINUE; END IF;
    INSERT INTO public.commission_payments (company_id, commission_id, employee_id, amount, paid_on, method, reference, created_by)
    VALUES (c.company_id, c.id, c.employee_id, v_due, v_on, v_method, v_ref, v_me) RETURNING id INTO v_pay;
    UPDATE public.commissions SET paid_amount = paid_amount + v_due, updated_at = now() WHERE id = c.id;
    INSERT INTO public.finance_transactions (company_id, transaction_type, direction, source_table, source_id, reference_number,
      amount, vat_amount, total_amount, transaction_date, payment_method, notes, created_by)
    VALUES (c.company_id, 'expense', 'outgoing', 'commission_payments', v_pay, v_ref, v_due, 0, v_due, v_on, v_method,
      'Commission · ' || coalesce(v_name, 'rep') || coalesce(' · ' || v_qnum, ''), v_me);
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END $function$;

COMMIT;
