-- Undo 20261223150000_payroll_pay_items.sql (allowances, claims and commission on the payslip).
-- Puts back the payslip employer-cost trigger as it was, removes the new triggers, functions, columns and table.
-- Claims and commission already marked paid through payroll stay paid (their payslip link is removed).
BEGIN;

DROP TRIGGER IF EXISTS trg_payslip_pay_items_status ON public.payment_approvals;
DROP TRIGGER IF EXISTS trg_payslip_pay_items_delete ON public.payment_approvals;
DROP FUNCTION IF EXISTS public._payslip_pay_items_status();
DROP FUNCTION IF EXISTS public._payslip_pay_items_settle(public.payment_approvals);
DROP FUNCTION IF EXISTS public._payslip_pay_items_unsettle(public.payment_approvals);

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
BEGIN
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
  ELSIF v_hours >= 1 AND v_gross > 0 THEN
    v_hourly := v_gross / v_hours;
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

ALTER TABLE public.commission_payments DROP COLUMN IF EXISTS payment_approval_id;
ALTER TABLE public.staff_claims DROP COLUMN IF EXISTS payment_approval_id;
ALTER TABLE public.payment_approvals DROP COLUMN IF EXISTS pay_items;
DROP FUNCTION IF EXISTS public.hr_set_employee_claims_mode(uuid, text);
ALTER TABLE public.employees DROP CONSTRAINT IF EXISTS employees_claims_pay_mode_check;
ALTER TABLE public.employees DROP COLUMN IF EXISTS claims_pay_mode;
DROP TABLE IF EXISTS public.employee_allowances;
DROP FUNCTION IF EXISTS public._employee_allowances_audit();
ALTER TABLE public.payroll_tax_years DROP COLUMN IF EXISTS km_rate, DROP COLUMN IF EXISTS subsistence_meals_day, DROP COLUMN IF EXISTS subsistence_incidental_day;

COMMIT;
