-- Payroll tax upgrade: SARS figures by tax year (not in code), employer UIF, SDL and ETI on every payslip.
-- Undo: supabase/maintenance/undo_20261210100000_payroll_tax_years.sql
-- Sources (checked 10 Dec 2026): SARS rates of tax for individuals; medical tax credit rates;
-- ETI changes from 1 April 2025; Budget 2026 FAQ (SDL 1% / R500 000; NMW R30.23 from 2 March 2026).

-- ── SARS figures, one row per tax year ───────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.payroll_tax_years (
  tax_year integer PRIMARY KEY,               -- 2027 = 1 March 2026 to 28 February 2027
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  brackets jsonb NOT NULL,                    -- [{"up_to": 245100, "base": 0, "rate": 0.18}, ..., {"up_to": null, ...}]
  rebate_primary numeric NOT NULL,
  rebate_secondary numeric NOT NULL,          -- 65 and older
  rebate_tertiary numeric NOT NULL,           -- 75 and older
  medical_credit_main numeric NOT NULL,       -- per month
  medical_credit_first_dependant numeric NOT NULL,
  medical_credit_other_dependant numeric NOT NULL,
  retirement_rate numeric NOT NULL,           -- 0.275
  retirement_cap_annual numeric NOT NULL,
  uif_rate numeric NOT NULL,                  -- employee share; employer pays the same
  uif_ceiling_monthly numeric NOT NULL,
  sdl_rate numeric NOT NULL,
  sdl_threshold_annual numeric NOT NULL,
  nmw_hourly numeric NOT NULL,                -- national minimum wage (ETI condition)
  eti jsonb NOT NULL,                         -- periods inside the year, see seed
  source text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.payroll_tax_years ENABLE ROW LEVEL SECURITY;
CREATE POLICY payroll_tax_years_read ON public.payroll_tax_years FOR SELECT TO authenticated USING (true);
CREATE POLICY payroll_tax_years_platform ON public.payroll_tax_years FOR ALL TO authenticated
  USING (public.platform_is_admin()) WITH CHECK (public.platform_is_admin());

-- ETI: low band up to "a" earns flat/a of pay, flat amount up to "b", then the taper down to "max".
-- Months 13-24 earn half. Under 160 hours: pay is grossed up to 160 hours, then the ETI is scaled back.
INSERT INTO public.payroll_tax_years VALUES
(2026, '2025-03-01', '2026-02-28',
 '[{"up_to":237100,"base":0,"rate":0.18},{"up_to":370500,"base":42678,"rate":0.26},{"up_to":512800,"base":77362,"rate":0.31},{"up_to":673000,"base":121475,"rate":0.36},{"up_to":857900,"base":179147,"rate":0.39},{"up_to":1817000,"base":251258,"rate":0.41},{"up_to":null,"base":644489,"rate":0.45}]',
 17235, 9444, 3145, 364, 364, 246, 0.275, 350000, 0.01, 17712, 0.01, 500000, 28.79,
 '[{"from":"2025-03-01","a":2000,"b":4500,"max":6500,"flat":1500,"taper":0.75},{"from":"2025-04-01","a":2500,"b":5500,"max":7500,"flat":1500,"taper":0.75}]',
 'SARS tables 2025/26; ETI amended from 1 April 2025', now()),
(2027, '2026-03-01', '2027-02-28',
 '[{"up_to":245100,"base":0,"rate":0.18},{"up_to":383100,"base":44118,"rate":0.26},{"up_to":530200,"base":79998,"rate":0.31},{"up_to":695800,"base":125599,"rate":0.36},{"up_to":887000,"base":185215,"rate":0.39},{"up_to":1878600,"base":259783,"rate":0.41},{"up_to":null,"base":666339,"rate":0.45}]',
 17820, 9765, 3249, 376, 376, 254, 0.275, 430000, 0.01, 17712, 0.01, 500000, 30.23,
 '[{"from":"2026-03-01","a":2500,"b":5500,"max":7500,"flat":1500,"taper":0.75}]',
 'SARS tables 2026/27 (Budget 2026); NMW R30.23 from 2 March 2026', now())
ON CONFLICT (tax_year) DO NOTHING;

-- ── Per-person ETI exclusions HR ticks ───────────────────────────────────────
ALTER TABLE public.employees
  ADD COLUMN IF NOT EXISTS eti_connected_person boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS eti_domestic_worker boolean NOT NULL DEFAULT false;

-- ── What the employer pays on each payslip ──────────────────────────────────
ALTER TABLE public.payment_approvals
  ADD COLUMN IF NOT EXISTS tax_year integer,
  ADD COLUMN IF NOT EXISTS paye_amount numeric(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS uif_employee numeric(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS uif_employer numeric(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS sdl_amount numeric(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS eti_amount numeric(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS eti_month integer,
  ADD COLUMN IF NOT EXISTS eti_note text,
  ADD COLUMN IF NOT EXISTS below_min_wage boolean NOT NULL DEFAULT false;

-- ── Helpers ─────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public._tax_year_for(p_day date)
RETURNS public.payroll_tax_years LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  -- The year that contains the day; if SARS has not published a newer year yet, the latest one before it.
  SELECT * FROM public.payroll_tax_years WHERE starts_on <= p_day
  ORDER BY (p_day <= ends_on) DESC, tax_year DESC LIMIT 1
$$;

-- A South African ID number: 13 digits with a valid check digit (Luhn).
CREATE OR REPLACE FUNCTION public._sa_id_valid(p_id text)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE d text := regexp_replace(coalesce(p_id, ''), '\s', '', 'g'); s int := 0; n int; i int;
BEGIN
  IF d !~ '^[0-9]{13}$' THEN RETURN false; END IF;
  FOR i IN 1..13 LOOP
    n := substr(d, 14 - i, 1)::int;
    IF i % 2 = 0 THEN n := n * 2; IF n > 9 THEN n := n - 9; END IF; END IF;
    s := s + n;
  END LOOP;
  RETURN s % 10 = 0;
END $$;

-- Date of birth from a South African ID number (YYMMDD...), when the record has none.
CREATE OR REPLACE FUNCTION public._sa_id_birth_date(p_id text, p_on date)
RETURNS date LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE d text := regexp_replace(coalesce(p_id, ''), '\s', '', 'g'); yy int; v date;
BEGIN
  IF d !~ '^[0-9]{6}' THEN RETURN NULL; END IF;
  yy := substr(d, 1, 2)::int;
  BEGIN
    v := make_date(CASE WHEN 2000 + yy > extract(year FROM p_on)::int THEN 1900 + yy ELSE 2000 + yy END,
                   substr(d, 3, 2)::int, substr(d, 5, 2)::int);
  EXCEPTION WHEN OTHERS THEN RETURN NULL;
  END;
  RETURN v;
END $$;

-- ETI for one month's pay (before the 160-hour scaling), from the rules in force on that day.
CREATE OR REPLACE FUNCTION public._eti_amount(p_eti jsonb, p_day date, p_pay160 numeric, p_month int)
RETURNS numeric LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE r jsonb; a numeric; b numeric; mx numeric; flat numeric; taper numeric; v numeric;
BEGIN
  SELECT x INTO r FROM jsonb_array_elements(p_eti) x WHERE (x->>'from')::date <= p_day ORDER BY (x->>'from')::date DESC LIMIT 1;
  IF r IS NULL OR p_pay160 <= 0 THEN RETURN 0; END IF;
  a := (r->>'a')::numeric; b := (r->>'b')::numeric; mx := (r->>'max')::numeric;
  flat := (r->>'flat')::numeric; taper := (r->>'taper')::numeric;
  IF p_pay160 > mx THEN RETURN 0; END IF;
  v := CASE WHEN p_pay160 < a THEN p_pay160 * flat / a
            WHEN p_pay160 < b THEN flat
            ELSE greatest(0, flat - taper * (p_pay160 - b)) END;
  IF p_month > 12 THEN v := v / 2; END IF;
  RETURN v;
END $$;

-- ── Employer UIF, SDL and ETI on every payslip (all paths: generate, payslip edits, imports) ──
CREATE OR REPLACE FUNCTION public._payslip_employer_costs()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  ty public.payroll_tax_years; prefs jsonb; e public.employees%ROWTYPE;
  v_gross numeric := greatest(0, coalesce(NEW.gross_pay, 0));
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
  IF v_hours >= 1 AND v_gross > 0 THEN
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
END $$;
REVOKE EXECUTE ON FUNCTION public._payslip_employer_costs() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_payslip_employer_costs ON public.payment_approvals;
CREATE TRIGGER trg_payslip_employer_costs
  BEFORE INSERT OR UPDATE OF gross_pay, deductions_breakdown, regular_hours, overtime_hours, period_start, period_end, employee_id, pay_basis
  ON public.payment_approvals FOR EACH ROW EXECUTE FUNCTION public._payslip_employer_costs();

-- Fill the new columns on existing payslips (only the new columns change).
UPDATE public.payment_approvals SET pay_basis = pay_basis;

-- Recalculate when the company switches SDL / ETI, or HR changes an employee's ETI details:
-- only payslips still waiting for approval, so approved and paid payslips never change.
CREATE OR REPLACE FUNCTION public.hr_refresh_employer_costs(p_company_id uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_n integer;
BEGIN
  IF auth.uid() IS NULL OR NOT public.role_is_hr_or_above(public.get_my_role(p_company_id)) THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  UPDATE public.payment_approvals SET pay_basis = pay_basis WHERE company_id = p_company_id AND status = 'pending';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$;

-- HR marks an employee as a connected person / domestic worker (both mean no ETI), then pending payslips are re-checked.
CREATE OR REPLACE FUNCTION public.hr_set_employee_eti(p_employee_id uuid, p_connected boolean, p_domestic boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_company uuid;
BEGIN
  SELECT company_id INTO v_company FROM public.employees WHERE id = p_employee_id;
  IF v_company IS NULL THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF auth.uid() IS NULL OR NOT public.role_is_hr_or_above(public.get_my_role(v_company)) THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  UPDATE public.employees SET eti_connected_person = coalesce(p_connected, false), eti_domestic_worker = coalesce(p_domestic, false)
   WHERE id = p_employee_id;
  UPDATE public.payment_approvals SET pay_basis = pay_basis WHERE employee_id = p_employee_id AND status = 'pending';
END $$;
REVOKE EXECUTE ON FUNCTION public.hr_refresh_employer_costs(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.hr_set_employee_eti(uuid, boolean, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hr_refresh_employer_costs(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.hr_set_employee_eti(uuid, boolean, boolean) TO authenticated;
