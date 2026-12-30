-- Overtime approval (31 Dec 2026).
-- When a company switches on "Pay overtime only when approved" (payroll setting overtime_needs_approval), clocked
-- overtime is paid only as far as HR approved it, day by day. This table keeps those decisions. Nothing changes for a
-- company that leaves the setting off: payroll ignores this table then.
-- approved_hours = clocked_hours: all approved; 0: declined; in between: partly approved.
CREATE TABLE IF NOT EXISTS public.overtime_approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  day date NOT NULL,
  clocked_hours numeric(6,2) NOT NULL CHECK (clocked_hours >= 0 AND clocked_hours <= 24),
  approved_hours numeric(6,2) NOT NULL CHECK (approved_hours >= 0 AND approved_hours <= clocked_hours),
  note text CHECK (note IS NULL OR char_length(note) <= 300),
  decided_by uuid,
  decided_by_employee uuid,
  decided_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (employee_id, day)
);
CREATE INDEX IF NOT EXISTS overtime_approvals_company_day ON public.overtime_approvals (company_id, day);
COMMENT ON TABLE public.overtime_approvals IS 'HR decisions on clocked overtime, per person per day (only used when payroll_preferences.overtime_needs_approval is on)';

ALTER TABLE public.overtime_approvals ENABLE ROW LEVEL SECURITY;
-- HR sees the company's decisions; a person sees their own. Changes only through the functions below.
DROP POLICY IF EXISTS overtime_approvals_read ON public.overtime_approvals;
CREATE POLICY overtime_approvals_read ON public.overtime_approvals FOR SELECT TO authenticated
  USING (public._payroll_hr_allowed(company_id)
         OR EXISTS (SELECT 1 FROM public.employees e WHERE e.id = overtime_approvals.employee_id AND e.user_id = auth.uid()));
REVOKE ALL ON public.overtime_approvals FROM anon;
GRANT SELECT ON public.overtime_approvals TO authenticated;

-- A day can't be decided (or undone) once that person's payslip for it is approved or paid, or the month is locked.
CREATE OR REPLACE FUNCTION public._overtime_day_open(p_company_id uuid, p_employee_id uuid, p_day date)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM public.payroll_period_locks l WHERE l.company_id = p_company_id AND p_day BETWEEN l.period_start AND l.period_end)
      THEN 'This payroll month is locked.'
    WHEN EXISTS (SELECT 1 FROM public.payment_approvals pa WHERE pa.company_id = p_company_id AND pa.employee_id = p_employee_id
                   AND p_day BETWEEN pa.period_start AND pa.period_end AND pa.status IN ('approved', 'paid'))
      THEN 'The payslip for this day is already approved.'
    ELSE NULL END
$function$;

-- Decide one or more days: [{employee_id, day, clocked_hours, approved_hours, note}].
CREATE OR REPLACE FUNCTION public.hr_decide_overtime(p_company_id uuid, p_items jsonb)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE it jsonb; v_emp uuid; v_day date; v_clocked numeric; v_approved numeric; v_note text; v_why text; v_old jsonb; n int := 0;
BEGIN
  IF auth.uid() IS NULL OR NOT public._payroll_hr_allowed(p_company_id) THEN RAISE EXCEPTION 'NOT_ALLOWED' USING ERRCODE = '42501'; END IF;
  IF jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 OR jsonb_array_length(p_items) > 500 THEN RAISE EXCEPTION 'Choose 1 to 500 days'; END IF;
  FOR it IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_emp := (it->>'employee_id')::uuid;
    v_day := (it->>'day')::date;
    v_clocked := round((it->>'clocked_hours')::numeric, 2);
    v_approved := round((it->>'approved_hours')::numeric, 2);
    v_note := nullif(trim(coalesce(it->>'note', '')), '');
    IF NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.id = v_emp AND e.company_id = p_company_id) THEN RAISE EXCEPTION 'Employee not found'; END IF;
    IF v_clocked IS NULL OR v_clocked <= 0 OR v_clocked > 24 THEN RAISE EXCEPTION 'Clocked overtime must be more than 0 and at most 24 hours'; END IF;
    IF v_approved IS NULL OR v_approved < 0 OR v_approved > v_clocked THEN RAISE EXCEPTION 'Approved hours must be 0 to %', v_clocked; END IF;
    v_why := public._overtime_day_open(p_company_id, v_emp, v_day);
    IF v_why IS NOT NULL THEN RAISE EXCEPTION '% (%)', v_why, v_day; END IF;
    SELECT to_jsonb(o) INTO v_old FROM public.overtime_approvals o WHERE o.employee_id = v_emp AND o.day = v_day;
    INSERT INTO public.overtime_approvals (company_id, employee_id, day, clocked_hours, approved_hours, note, decided_by, decided_by_employee, decided_at)
    VALUES (p_company_id, v_emp, v_day, v_clocked, v_approved, left(v_note, 300), auth.uid(), public._payroll_actor_employee(p_company_id), now())
    ON CONFLICT (employee_id, day) DO UPDATE SET clocked_hours = EXCLUDED.clocked_hours, approved_hours = EXCLUDED.approved_hours,
      note = EXCLUDED.note, decided_by = EXCLUDED.decided_by, decided_by_employee = EXCLUDED.decided_by_employee, decided_at = now();
    PERFORM public.write_audit_event(p_company_id, 'payroll.overtime.decided', 'employee', v_emp::text, v_old,
      jsonb_build_object('day', v_day, 'clocked_hours', v_clocked, 'approved_hours', v_approved, 'note', v_note), NULL);
    n := n + 1;
  END LOOP;
  RETURN n;
END $function$;

-- Undo a decision (the day goes back to waiting).
CREATE OR REPLACE FUNCTION public.hr_clear_overtime_decision(p_company_id uuid, p_employee_id uuid, p_day date)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_old jsonb; v_why text;
BEGIN
  IF auth.uid() IS NULL OR NOT public._payroll_hr_allowed(p_company_id) THEN RAISE EXCEPTION 'NOT_ALLOWED' USING ERRCODE = '42501'; END IF;
  v_why := public._overtime_day_open(p_company_id, p_employee_id, p_day);
  IF v_why IS NOT NULL THEN RAISE EXCEPTION '% (%)', v_why, p_day; END IF;
  DELETE FROM public.overtime_approvals o WHERE o.company_id = p_company_id AND o.employee_id = p_employee_id AND o.day = p_day RETURNING to_jsonb(o) INTO v_old;
  IF v_old IS NOT NULL THEN
    PERFORM public.write_audit_event(p_company_id, 'payroll.overtime.undone', 'employee', p_employee_id::text, v_old, NULL, NULL);
  END IF;
END $function$;

REVOKE ALL ON FUNCTION public._overtime_day_open(uuid, uuid, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.hr_decide_overtime(uuid, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.hr_clear_overtime_decision(uuid, uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hr_decide_overtime(uuid, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.hr_clear_overtime_decision(uuid, uuid, date) TO authenticated;
