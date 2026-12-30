-- ETI hours (31 Dec 2026).
-- 1. Paid public holidays not worked count as paid hours (the payslip line 'Public holidays (N)' x the normal daily
--    hours). They were left out, so ETI was not pro-rated and the minimum-wage check used too few hours.
-- 2. Someone not on a monthly salary with pay but no hours gets no ETI ('No hours recorded'). Before, they were treated
--    as full-time and could get the full ETI.
-- Nothing else changes.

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
  v_hol_days numeric := 0; -- NEW (hours for paid public holidays)
  v_not_sdl numeric; -- 31 Dec 2026: severance and lump sums on leaving (SDL Act s3(4)(c))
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
  NEW.eti_remuneration := NULL; NEW.eti_hours := NULL; NEW.eti_wage_rate := NULL; NEW.eti_min_wage := NULL; -- NEW (ETI records)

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
    -- Severance benefits (3901) and lump sums on leaving (3907), paid with a SARS directive, are amounts under par (d) of
    -- "gross income": not leviable (SDL Act s3(4)(c)). Payslip lines 'ls:3901:...' / 'ls:3907:...' (31 Dec 2026).
    v_not_sdl := coalesce((SELECT sum((x->>'amount')::numeric) FROM jsonb_array_elements(
      CASE WHEN jsonb_typeof(NEW.payslip_lines->'extraEarnings') = 'array' THEN NEW.payslip_lines->'extraEarnings' ELSE '[]'::jsonb END) x
      WHERE coalesce(x->>'id', '') ~ '^ls:(3901|3907):'), 0);
    NEW.sdl_amount := round(greatest(0, v_gross - v_not_sdl) * ty.sdl_rate, 2);
  END IF;

  -- Minimum wage check (also needed for the company-wide ETI rule).
  v_hours := coalesce(NEW.regular_hours, 0) + coalesce(NEW.overtime_hours, 0);
  -- NEW (31 Dec 2026): paid public holidays not worked are paid hours too. The pay engine pays them as one line
  -- 'Public holidays (N)' (N days at the normal daily hours) but leaves them out of regular_hours.
  v_hol_days := coalesce((SELECT sum((regexp_match(x->>'label', '^Public holidays \((\d+)\)$'))[1]::numeric) FROM jsonb_array_elements(
    CASE WHEN jsonb_typeof(NEW.earnings_breakdown) = 'array' THEN NEW.earnings_breakdown ELSE '[]'::jsonb END) x), 0);
  IF NOT coalesce(NEW.pay_basis, '') ILIKE 'month%' THEN
    v_hours := v_hours + v_hol_days * coalesce(nullif(e.daily_hours, 0), 8);
  END IF;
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

  -- NEW (ETI records, 31 Dec 2026): keep the figures used, for the e@syFile monthly ETI records (7002 pay, 7007 hours at
  -- most 160, 7008 hourly wage paid, 7003 hourly minimum wage). The calculation below is unchanged.
  NEW.eti_remuneration := round(v_gross, 2);
  NEW.eti_hours := round(least(160, greatest(0, v_hours)), 4);
  NEW.eti_wage_rate := round(v_hourly, 2);
  NEW.eti_min_wage := round(ty.nmw_hourly, 2);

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
    -- NEW (31 Dec 2026): pay but no hours (not salaried): ETI cannot be worked out, so none is claimed.
    WHEN v_hours < 1 AND NOT coalesce(NEW.pay_basis, '') ILIKE 'month%' THEN 'No hours recorded'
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
