-- Allowances, staff claims and commission on the payslip – 23 Dec 2026.
--
-- 1. SARS figures per tax year: rate per km for reimbursive travel and the daily subsistence amounts.
-- 2. employee_allowances: allowances paid every month until changed (travel allowance, cellphone / other
--    taxable). Only HR (and above) of the employee's company can see or change them; every change is written
--    to the company audit log.
-- 3. employees.claims_pay_mode: how this person's approved claims are paid (NULL = the company setting in
--    company_settings.payroll_preferences->>'claims_pay_mode', 'payroll' by default).
-- 4. payment_approvals.pay_items: the allowances, claims and commission on a payslip, written by the payroll
--    function. Each also sits in payslip_lines.extraEarnings (id 'pi:...') so gross, the PDF and the employee
--    app show it. pay_items.totals.non_taxable is the part that is not taxed.
-- 5. When a payslip is approved, its claims are marked paid and its commission is recorded as paid
--    (method 'payroll'). If the payslip goes back to pending / rejected, or is deleted, that is undone.
-- 6. SDL, ETI and the minimum-wage check leave out what is not taxed (and, for the minimum wage, allowances
--    and claims), as SARS and the National Minimum Wage Act require.
-- Undo: maintenance/undo_20261223150000_payroll_pay_items.sql

BEGIN;

-- 1. SARS figures ------------------------------------------------------------------------------
ALTER TABLE public.payroll_tax_years
  ADD COLUMN IF NOT EXISTS km_rate numeric(6,2),
  ADD COLUMN IF NOT EXISTS subsistence_meals_day numeric(8,2),
  ADD COLUMN IF NOT EXISTS subsistence_incidental_day numeric(8,2);
COMMENT ON COLUMN public.payroll_tax_years.km_rate IS 'SARS prescribed rate per km for reimbursive business travel (PAYE-GEN-01-G03).';
COMMENT ON COLUMN public.payroll_tax_years.subsistence_meals_day IS 'SARS deemed daily amount: meals and incidental costs, local travel.';
COMMENT ON COLUMN public.payroll_tax_years.subsistence_incidental_day IS 'SARS deemed daily amount: incidental costs only, local travel.';
-- 2025/26: R4.76/km, R570 / R176. 2026/27: R4.95/km (from 1 March 2026), R595 / R184.
UPDATE public.payroll_tax_years SET km_rate = 4.76, subsistence_meals_day = 570, subsistence_incidental_day = 176 WHERE tax_year = 2026;
UPDATE public.payroll_tax_years SET km_rate = 4.95, subsistence_meals_day = 595, subsistence_incidental_day = 184 WHERE tax_year = 2027;

-- 2. Allowances every month ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.employee_allowances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('travel', 'taxable')),
  label text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 60),
  amount numeric(12,2) NOT NULL CHECK (amount > 0 AND amount < 1000000),
  business_use_80 boolean NOT NULL DEFAULT false,
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.employee_allowances IS
  'Allowances paid every month until changed. travel: fixed travel allowance, PAYE on 80% (20% when business_use_80), IRP5 3701. taxable: cellphone / other, fully taxed, IRP5 3713.';
CREATE INDEX IF NOT EXISTS employee_allowances_employee_idx ON public.employee_allowances (employee_id);
-- One travel allowance per person.
CREATE UNIQUE INDEX IF NOT EXISTS employee_allowances_one_travel ON public.employee_allowances (employee_id) WHERE kind = 'travel';

ALTER TABLE public.employee_allowances ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS employee_allowances_hr ON public.employee_allowances;
CREATE POLICY employee_allowances_hr ON public.employee_allowances FOR ALL TO authenticated
  USING (company_id = ANY (public.user_company_ids()) AND public.role_is_hr_or_above(public.get_my_role(company_id)))
  WITH CHECK (
    company_id = ANY (public.user_company_ids()) AND public.role_is_hr_or_above(public.get_my_role(company_id))
    AND EXISTS (SELECT 1 FROM public.employees e WHERE e.id = employee_id AND e.company_id = employee_allowances.company_id)
  );
REVOKE ALL ON public.employee_allowances FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.employee_allowances TO authenticated;

CREATE OR REPLACE FUNCTION public._employee_allowances_audit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.employee_allowances%ROWTYPE := coalesce(NEW, OLD);
BEGIN
  IF TG_OP = 'UPDATE' THEN NEW.updated_at := now(); END IF;
  BEGIN
    PERFORM public.write_audit_event(r.company_id, 'employee.allowance.' || lower(TG_OP), 'employee', r.employee_id::text,
      CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE jsonb_build_object('kind', OLD.kind, 'label', OLD.label, 'amount', OLD.amount, 'business_use_80', OLD.business_use_80) END,
      CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE jsonb_build_object('kind', NEW.kind, 'label', NEW.label, 'amount', NEW.amount, 'business_use_80', NEW.business_use_80) END,
      '{}'::jsonb);
  EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'audit_write_failed: % %', SQLSTATE, SQLERRM;
  END;
  RETURN coalesce(NEW, OLD);
END $$;
DROP TRIGGER IF EXISTS trg_employee_allowances_audit ON public.employee_allowances;
CREATE TRIGGER trg_employee_allowances_audit BEFORE INSERT OR UPDATE OR DELETE ON public.employee_allowances
  FOR EACH ROW EXECUTE FUNCTION public._employee_allowances_audit();

-- 3. How this person's claims are paid ---------------------------------------------------------
ALTER TABLE public.employees ADD COLUMN IF NOT EXISTS claims_pay_mode text;
ALTER TABLE public.employees DROP CONSTRAINT IF EXISTS employees_claims_pay_mode_check;
ALTER TABLE public.employees ADD CONSTRAINT employees_claims_pay_mode_check
  CHECK (claims_pay_mode IS NULL OR claims_pay_mode IN ('payroll', 'separate'));
COMMENT ON COLUMN public.employees.claims_pay_mode IS
  'How approved staff claims are paid: payroll (with the salary), separate, or NULL for the company setting.';

CREATE OR REPLACE FUNCTION public.hr_set_employee_claims_mode(p_employee_id uuid, p_mode text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_company uuid; v_before text; v_mode text := nullif(btrim(coalesce(p_mode, '')), '');
BEGIN
  SELECT company_id, claims_pay_mode INTO v_company, v_before FROM public.employees WHERE id = p_employee_id;
  IF v_company IS NULL THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF auth.uid() IS NULL OR NOT public.role_is_hr_or_above(public.get_my_role(v_company)) THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  IF v_mode = 'company' THEN v_mode := NULL; END IF;
  IF v_mode IS NOT NULL AND v_mode NOT IN ('payroll', 'separate') THEN RAISE EXCEPTION 'BAD_MODE'; END IF;
  UPDATE public.employees SET claims_pay_mode = v_mode WHERE id = p_employee_id;
  BEGIN
    PERFORM public.write_audit_event(v_company, 'employee.claims_pay_mode', 'employee', p_employee_id::text,
      jsonb_build_object('mode', v_before), jsonb_build_object('mode', v_mode), '{}'::jsonb);
  EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'audit_write_failed: % %', SQLSTATE, SQLERRM;
  END;
END $$;
REVOKE ALL ON FUNCTION public.hr_set_employee_claims_mode(uuid, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.hr_set_employee_claims_mode(uuid, text) TO authenticated;

-- 4. Pay items on a payslip, and the links back --------------------------------------------------
ALTER TABLE public.payment_approvals ADD COLUMN IF NOT EXISTS pay_items jsonb;
COMMENT ON COLUMN public.payment_approvals.pay_items IS
  'Allowances, staff claims and commission on this payslip, with the taxed part and IRP5 code of each: {allowances[], claims[], commission[], excluded_claims[], excluded_commission[], totals{amount, taxable, non_taxable, commission, allowances, claims}}.';

ALTER TABLE public.staff_claims ADD COLUMN IF NOT EXISTS payment_approval_id uuid REFERENCES public.payment_approvals(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS staff_claims_payment_approval_idx ON public.staff_claims (payment_approval_id) WHERE payment_approval_id IS NOT NULL;
COMMENT ON COLUMN public.staff_claims.payment_approval_id IS 'The payslip this claim is paid on (claims paid with the salary).';

ALTER TABLE public.commission_payments ADD COLUMN IF NOT EXISTS payment_approval_id uuid REFERENCES public.payment_approvals(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS commission_payments_payment_approval_idx ON public.commission_payments (payment_approval_id) WHERE payment_approval_id IS NOT NULL;
COMMENT ON COLUMN public.commission_payments.payment_approval_id IS 'The payslip this commission was paid on (method payroll).';

-- 5. Approving a payslip pays its claims and commission; un-approving undoes it ---------------------
CREATE OR REPLACE FUNCTION public._payslip_pay_items_settle(p public.payment_approvals)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_ref text := 'Payslip ' || to_char(coalesce(p.period_start, current_date), 'Mon YYYY');
  v_on date := (now() AT TIME ZONE 'Africa/Johannesburg')::date;
  x jsonb; v_due numeric; v_amt numeric; v_id uuid;
BEGIN
  IF p.pay_items IS NULL OR jsonb_typeof(p.pay_items) <> 'object' THEN RETURN; END IF;
  -- Claims: only approved, unpaid claims of this person.
  FOR x IN SELECT * FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p.pay_items->'claims') = 'array' THEN p.pay_items->'claims' ELSE '[]'::jsonb END) LOOP
    BEGIN v_id := (x->>'id')::uuid; EXCEPTION WHEN OTHERS THEN CONTINUE; END;
    UPDATE public.staff_claims SET status = 'paid', paid_at = v_on, payment_reference = v_ref,
           payment_approval_id = p.id, updated_at = now()
     WHERE id = v_id AND company_id = p.company_id AND employee_id = p.employee_id AND status = 'approved'
       AND (payment_approval_id IS NULL OR payment_approval_id = p.id);
  END LOOP;
  -- Commission from quotes: what is still to pay, at most the amount on the payslip.
  FOR x IN SELECT * FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p.pay_items->'commission') = 'array' THEN p.pay_items->'commission' ELSE '[]'::jsonb END) LOOP
    IF coalesce(x->>'commission_id', '') = '' THEN CONTINUE; END IF;
    BEGIN v_id := (x->>'commission_id')::uuid; EXCEPTION WHEN OTHERS THEN CONTINUE; END;
    IF EXISTS (SELECT 1 FROM public.commission_payments WHERE commission_id = v_id AND payment_approval_id = p.id) THEN CONTINUE; END IF;
    SELECT t.to_pay INTO v_due FROM public._commission_rows(p.company_id, p.employee_id) t WHERE t.id = v_id;
    v_amt := least(coalesce(v_due, 0), greatest(0, coalesce((x->>'amount')::numeric, 0)));
    IF v_amt <= 0 THEN CONTINUE; END IF;
    INSERT INTO public.commission_payments (company_id, commission_id, employee_id, amount, paid_on, method, reference, created_by, payment_approval_id)
    VALUES (p.company_id, v_id, p.employee_id, v_amt, v_on, 'payroll', v_ref, NULL, p.id);
    UPDATE public.commissions SET paid_amount = paid_amount + v_amt, updated_at = now() WHERE id = v_id;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public._payslip_pay_items_unsettle(p public.payment_approvals)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r record;
BEGIN
  UPDATE public.staff_claims SET status = 'approved', paid_at = NULL, payment_reference = NULL, updated_at = now()
   WHERE payment_approval_id = p.id AND status = 'paid';
  FOR r IN SELECT id, commission_id, amount FROM public.commission_payments WHERE payment_approval_id = p.id FOR UPDATE LOOP
    UPDATE public.commissions SET paid_amount = greatest(0, paid_amount - r.amount), updated_at = now() WHERE id = r.commission_id;
    DELETE FROM public.commission_payments WHERE id = r.id;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public._payslip_pay_items_status()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM public._payslip_pay_items_unsettle(OLD);
    RETURN OLD;
  END IF;
  IF NEW.status IN ('approved', 'paid') AND coalesce(OLD.status, '') NOT IN ('approved', 'paid') THEN
    PERFORM public._payslip_pay_items_settle(NEW);
  ELSIF coalesce(OLD.status, '') IN ('approved', 'paid') AND NEW.status NOT IN ('approved', 'paid') THEN
    PERFORM public._payslip_pay_items_unsettle(NEW);
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_payslip_pay_items_status ON public.payment_approvals;
CREATE TRIGGER trg_payslip_pay_items_status AFTER UPDATE OF status ON public.payment_approvals
  FOR EACH ROW EXECUTE FUNCTION public._payslip_pay_items_status();
DROP TRIGGER IF EXISTS trg_payslip_pay_items_delete ON public.payment_approvals;
CREATE TRIGGER trg_payslip_pay_items_delete BEFORE DELETE ON public.payment_approvals
  FOR EACH ROW EXECUTE FUNCTION public._payslip_pay_items_status();

REVOKE ALL ON FUNCTION public._payslip_pay_items_settle(public.payment_approvals) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public._payslip_pay_items_unsettle(public.payment_approvals) FROM public, anon, authenticated;

-- 6. SDL, ETI and the minimum-wage check on the right pay -------------------------------------------
-- (Only the three marked lines change from the 23 Dec 2026 version.)
CREATE OR REPLACE FUNCTION public._payslip_employer_costs()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  ty public.payroll_tax_years; prefs jsonb; e public.employees%ROWTYPE;
  v_gross numeric := greatest(0, coalesce(NEW.gross_pay, 0) - coalesce((SELECT sum((x->>'amount')::numeric) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(NEW.deductions_breakdown) = 'array' THEN NEW.deductions_breakdown ELSE '[]'::jsonb END) x WHERE lower(trim(x->>'label')) LIKE 'unpaid leave%'), 0));
  v_hours numeric; v_dob date; v_age int; v_month int; v_pay160 numeric; v_eti numeric := 0; v_note text;
  v_hourly numeric; v_monthly_hours numeric; v_etirow jsonb; v_max numeric;
  v_wage numeric; -- NEW: pay for the minimum-wage check (no allowances or claims)
BEGIN
  -- NEW: what is not taxed (part of allowances and claims) is not pay for SDL or ETI.
  v_wage := greatest(0, v_gross - coalesce((NEW.pay_items->'totals'->>'allowances')::numeric, 0) - coalesce((NEW.pay_items->'totals'->>'claims')::numeric, 0));
  v_gross := greatest(0, v_gross - coalesce((NEW.pay_items->'totals'->>'non_taxable')::numeric, 0));
  ty := public._tax_year_for(coalesce(NEW.period_end, NEW.period_start, current_date));
  NEW.tax_year := ty.tax_year;
  NEW.paye_amount := coalesce((SELECT sum((x->>'amount')::numeric) FROM jsonb_array_elements(
    CASE WHEN jsonb_typeof(NEW.deductions_breakdown) = 'array' THEN NEW.deductions_breakdown ELSE '[]'::jsonb END) x
    WHERE upper(trim(x->>'label')) = 'PAYE'), 0);
  NEW.uif_employee := coalesce((SELECT sum((x->>'amount')::numeric) FROM jsonb_array_elements(
    CASE WHEN jsonb_typeof(NEW.deductions_breakdown) = 'array' THEN NEW.deductions_breakdown ELSE '[]'::jsonb END) x
    WHERE upper(trim(x->>'label')) = 'UIF'), 0);
  NEW.uif_employer := 0; NEW.sdl_amount := 0; NEW.eti_amount := 0; NEW.eti_month := NULL; NEW.eti_note := NULL; NEW.below_min_wage := false;

  SELECT * INTO e FROM public.employees WHERE id = NEW.employee_id;
  IF NOT FOUND OR lower(coalesce(e.worker_type, '')) IN ('contractor', 'subcontractor') OR ty.tax_year IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT coalesce(payroll_preferences, '{}'::jsonb) INTO prefs FROM public.company_settings WHERE company_id = NEW.company_id;
  prefs := coalesce(prefs, '{}'::jsonb);

  -- Employer UIF matches the employee's 1% (same ceiling).
  NEW.uif_employer := NEW.uif_employee;
  -- SDL: 1% of pay when the company is registered for SDL.
  IF coalesce((prefs->>'sdl_registered')::boolean, false) THEN
    NEW.sdl_amount := round(v_gross * ty.sdl_rate, 2);
  END IF;

  -- Minimum wage check (also needed for the company-wide ETI rule).
  v_hours := coalesce(NEW.regular_hours, 0) + coalesce(NEW.overtime_hours, 0);
  v_monthly_hours := coalesce(nullif(e.daily_hours, 0), 8) * coalesce(nullif(e.work_days_weekly, 0), 5) * 52 / 12.0;
  -- Salaried staff are paid for the whole month, whatever was clocked.
  IF coalesce(NEW.pay_basis, '') ILIKE 'month%' THEN v_hours := greatest(v_hours, v_monthly_hours); END IF;
  -- Salaried: compare the contracted monthly salary, so a short month (unpaid leave, started mid-month) is not flagged.
  IF coalesce(NEW.pay_basis, '') ILIKE 'month%' AND coalesce(e.monthly_salary::numeric, 0) > 0 THEN
    v_hourly := e.monthly_salary::numeric / v_monthly_hours;
    NEW.below_min_wage := v_hourly < ty.nmw_hourly - 0.005;
  ELSIF v_hours >= 1 AND v_wage > 0 THEN                       -- NEW: v_wage
    v_hourly := v_wage / v_hours;                              -- NEW: v_wage
    NEW.below_min_wage := v_hourly < ty.nmw_hourly - 0.005;
  END IF;

  IF NOT coalesce((prefs->>'eti_registered')::boolean, false) THEN RETURN NEW; END IF;

  -- Who qualifies for ETI.
  v_dob := coalesce(e.date_of_birth, public._sa_id_birth_date(e.id_number, NEW.period_end));
  v_age := CASE WHEN v_dob IS NULL THEN NULL ELSE extract(year FROM age(NEW.period_end, v_dob))::int END;
  v_month := CASE WHEN e.employment_date IS NULL THEN NULL
    ELSE (extract(year FROM NEW.period_end)::int - extract(year FROM e.employment_date)::int) * 12
       + (extract(month FROM NEW.period_end)::int - extract(month FROM e.employment_date)::int) + 1 END;
  SELECT x INTO v_etirow FROM jsonb_array_elements(ty.eti) x WHERE (x->>'from')::date <= NEW.period_end ORDER BY (x->>'from')::date DESC LIMIT 1;
  v_max := coalesce((v_etirow->>'max')::numeric, 0);
  v_note := CASE
    WHEN e.eti_connected_person THEN 'Connected person'
    WHEN e.eti_domestic_worker THEN 'Domestic worker'
    WHEN NOT public._sa_id_valid(e.id_number) THEN 'No valid SA ID number'
    WHEN e.employment_date IS NULL THEN 'No start date'
    WHEN e.employment_date < '2013-10-01' THEN 'Started before Oct 2013'
    WHEN v_month > 24 THEN 'Past 24 months'
    WHEN NOT coalesce((prefs->>'eti_sez')::boolean, false) AND (v_age IS NULL OR v_age < 18 OR v_age > 29) THEN
      CASE WHEN v_age IS NULL THEN 'No date of birth' WHEN v_age < 18 THEN 'Under 18' ELSE 'Over 29' END
    WHEN v_gross <= 0 THEN 'No pay'
    WHEN NEW.below_min_wage THEN 'Below minimum wage'
    ELSE NULL END;
  IF v_note IS NULL THEN
    v_pay160 := CASE WHEN v_hours >= 160 OR v_hours < 1 THEN v_gross ELSE v_gross * 160 / v_hours END;
    IF v_pay160 > v_max THEN
      v_note := 'Pay over R' || to_char(v_max, 'FM999999');
    ELSE
      v_eti := public._eti_amount(ty.eti, NEW.period_end, v_pay160, v_month);
      IF v_hours >= 1 AND v_hours < 160 THEN v_eti := v_eti * v_hours / 160; END IF;
      NEW.eti_amount := round(v_eti, 2);
      NEW.eti_month := v_month;
      v_note := 'Month ' || v_month || ' of 24' || CASE WHEN v_hours >= 1 AND v_hours < 160 THEN ' · ' || round(v_hours) || ' hours' ELSE '' END;
    END IF;
  END IF;
  NEW.eti_note := v_note;
  RETURN NEW;
END $function$;

COMMIT;
