-- Leave by the Basic Conditions of Employment Act (BCEA), plus two company choices.
--  * Annual leave (s20): 21 consecutive days = 3 x the days the employee works in a week (15 on a 5-day week, 18 on 6, 12 on 4).
--    The company's annual days are for a 5-day week and are adjusted to each employee's work week; never below the legal minimum.
--  * Sick leave (s22): 6 weeks of work days per 36-month cycle from the start date (30 on a 5-day week, 36 on 6);
--    in the first 6 months, 1 day for every 26 days worked. No start date: a third of that per leave year.
--  * Family responsibility (s27): 3 days a year, only after 4 months' service and for staff working at least 4 days a week.
--  * Company choices (Leave settings): new_starter_mode 'prorata' (default) | 'full'; maternity_paid true (default) | false.

-- Days per leave type for the company: sick leave is now per 3-year cycle (5-day week), default 30.
CREATE OR REPLACE FUNCTION public._leave_default_days(p_company_id uuid, p_leave_type text)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE ls jsonb; v_key text; v_dflt numeric; v_val text; c jsonb;
BEGIN
  SELECT coalesce(leave_settings, '{}'::jsonb) INTO ls FROM public.company_settings WHERE company_id = p_company_id;
  ls := coalesce(ls, '{}'::jsonb);
  SELECT k, d INTO v_key, v_dflt FROM (VALUES
    ('annual leave', 'annual_leave_days', 15), ('sick leave', 'sick_leave_days', 30),
    ('family responsibility', 'family_responsibility_days', 3), ('maternity leave', 'maternity_leave_days', 60),
    ('paternity leave', 'paternity_leave_days', 10), ('study leave', 'study_leave_days', 5),
    ('unpaid leave', 'unpaid_leave_days', 365)) AS t(n, k, d)
   WHERE t.n = lower(trim(p_leave_type));
  IF v_key IS NOT NULL THEN
    v_val := ls->>v_key;
    RETURN CASE WHEN v_val ~ '^\d+(\.\d+)?$' THEN v_val::numeric ELSE v_dflt END;
  END IF;
  FOR c IN SELECT * FROM jsonb_array_elements(CASE WHEN jsonb_typeof(ls->'custom_leave_types') = 'array' THEN ls->'custom_leave_types' ELSE '[]'::jsonb END) LOOP
    IF lower(trim(c->>'name')) = lower(trim(p_leave_type)) AND (c->>'days') ~ '^\d+(\.\d+)?$' THEN RETURN (c->>'days')::numeric; END IF;
  END LOOP;
  RETURN 0;
END $function$;

-- The period a leave type is counted in: sick leave uses the 36-month cycle from the start date, others the leave year.
CREATE OR REPLACE FUNCTION public._leave_period_for(p_employee_id uuid, p_leave_type text, p_day date DEFAULT CURRENT_DATE)
 RETURNS TABLE(year_start date, year_end date)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_emp date; v_age interval; k int;
BEGIN
  IF lower(trim(p_leave_type)) = 'sick leave' THEN
    SELECT e.employment_date INTO v_emp FROM public.employees e WHERE e.id = p_employee_id;
    IF v_emp IS NOT NULL AND v_emp <= p_day THEN
      v_age := age(p_day, v_emp);
      k := (extract(year FROM v_age)::int * 12 + extract(month FROM v_age)::int) / 36;
      year_start := (v_emp + make_interval(months => 36 * k))::date;
      year_end := (v_emp + make_interval(months => 36 * (k + 1)) - interval '1 day')::date;
      RETURN NEXT;
      RETURN;
    END IF;
  END IF;
  RETURN QUERY SELECT y.year_start, y.year_end FROM public._leave_year_for(p_employee_id, p_day) y;
END $function$;

-- Days the employee is entitled to in a full period, by law and company settings. p_row_days: days HR set for this person.
CREATE OR REPLACE FUNCTION public._leave_entitlement(p_employee_id uuid, p_leave_type text, p_row_days numeric DEFAULT NULL)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_company uuid; v_wd int; v_emp date; v_def numeric;
BEGIN
  SELECT e.company_id, CASE WHEN e.work_days_weekly BETWEEN 1 AND 7 THEN e.work_days_weekly ELSE 5 END, e.employment_date
    INTO v_company, v_wd, v_emp FROM public.employees e WHERE e.id = p_employee_id;
  v_wd := coalesce(v_wd, 5);
  v_def := public._leave_default_days(v_company, p_leave_type);
  CASE lower(trim(p_leave_type))
    WHEN 'annual leave' THEN
      RETURN greatest(coalesce(p_row_days, round(round(v_def * v_wd / 5.0 * 2) / 2, 1)), 3 * v_wd);
    WHEN 'sick leave' THEN
      -- No start date: the cycle can't be worked out, so a year's share (a third) per leave year.
      IF v_emp IS NULL THEN
        RETURN greatest(coalesce(p_row_days, round(round(v_def * v_wd / 5.0 / 3 * 2) / 2, 1)), 2 * v_wd);
      END IF;
      RETURN greatest(coalesce(p_row_days, round(round(v_def * v_wd / 5.0 * 2) / 2, 1)), 6 * v_wd);
    WHEN 'family responsibility' THEN
      IF v_wd < 4 OR (v_emp IS NOT NULL AND v_emp > (CURRENT_DATE - interval '4 months')::date) THEN RETURN 0; END IF;
      RETURN greatest(coalesce(p_row_days, v_def), 3);
    ELSE
      RETURN coalesce(p_row_days, v_def);
  END CASE;
END $function$;

-- Approved leave in the current period for that type.
CREATE OR REPLACE FUNCTION public._leave_approved_days(p_employee_id uuid, p_leave_type text)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT coalesce(sum(r.total_days), 0)::numeric
    FROM public.leave_requests r, public._leave_period_for(p_employee_id, p_leave_type) y
   WHERE r.employee_id = p_employee_id AND r.status = 'approved'
     AND lower(trim(r.leave_type)) = lower(trim(p_leave_type))
     AND r.start_date BETWEEN y.year_start AND y.year_end
$function$;

-- Share of the year's annual leave earned so far (monthly build-up, or new starters part way through the year).
CREATE OR REPLACE FUNCTION public._leave_accrual_factor(p_employee_id uuid, p_leave_type text, p_ys date, p_ye date)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_mode text; v_new text; v_emp date; v_start date; v_age interval; v_months int;
BEGIN
  IF lower(trim(p_leave_type)) <> 'annual leave' THEN RETURN 1; END IF;
  SELECT coalesce(cs.leave_settings->>'accrual_mode', 'upfront'), coalesce(cs.leave_settings->>'new_starter_mode', 'prorata'), e.employment_date
    INTO v_mode, v_new, v_emp
    FROM public.employees e LEFT JOIN public.company_settings cs ON cs.company_id = e.company_id WHERE e.id = p_employee_id;
  v_start := greatest(p_ys, coalesce(v_emp, p_ys));
  IF v_start > p_ye THEN RETURN 0; END IF;
  IF v_mode = 'monthly' THEN
    IF current_date < v_start THEN RETURN 0; END IF;
    v_age := age(least(current_date, p_ye) + 1, v_start);
    v_months := extract(year FROM v_age)::int * 12 + extract(month FROM v_age)::int;
    RETURN least(1, round(v_months / 12.0, 4));
  END IF;
  -- All at the start of the year. A new starter gets the share of the year left, unless the company gives the full year.
  IF v_new = 'full' THEN RETURN 1; END IF;
  RETURN round((p_ye - v_start + 1)::numeric / (p_ye - p_ys + 1), 4);
END $function$;

CREATE OR REPLACE FUNCTION public._leave_balance(p_employee_id uuid, p_leave_type text)
 RETURNS TABLE(annual_days numeric, factor numeric, entitled numeric, carried numeric, carried_expires_on date, carried_eff numeric, used_before numeric, approved numeric, used numeric, remaining numeric, expires_on date, has_row boolean, year_start date, year_end date)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_variable
DECLARE b public.employee_leave_balances; v_company uuid; v_emp date; v_wd int; ys date; ye date; v_annual numeric; v_ub numeric; v_car numeric;
  v_car_exp date; v_appr numeric; v_appr_until numeric; v_from_car numeric; v_f numeric; v_wdays int;
BEGIN
  SELECT e.company_id, e.employment_date, CASE WHEN e.work_days_weekly BETWEEN 1 AND 7 THEN e.work_days_weekly ELSE 5 END
    INTO v_company, v_emp, v_wd FROM public.employees e WHERE e.id = p_employee_id;
  SELECT y.year_start, y.year_end INTO ys, ye FROM public._leave_period_for(p_employee_id, p_leave_type) y;
  SELECT * INTO b FROM public.employee_leave_balances x WHERE x.employee_id = p_employee_id AND lower(trim(x.leave_type)) = lower(trim(p_leave_type));
  v_annual := public._leave_entitlement(p_employee_id, p_leave_type, b.annual_days);
  v_ub := CASE WHEN b.id IS NOT NULL AND b.year_start IS NOT DISTINCT FROM ys THEN b.used_before ELSE 0 END;
  v_car := CASE WHEN b.id IS NOT NULL AND b.year_start IS NOT DISTINCT FROM ys THEN coalesce(b.carried_days, 0) ELSE 0 END;
  v_car_exp := CASE WHEN v_car > 0 THEN b.carried_expires_on END;
  v_appr := public._leave_approved_days(p_employee_id, p_leave_type);
  v_f := public._leave_accrual_factor(p_employee_id, p_leave_type, ys, ye);
  -- Sick leave in the first 6 months: 1 day for every 26 days worked (work days since the start date).
  IF lower(trim(p_leave_type)) = 'sick leave' AND v_emp IS NOT NULL AND ys = v_emp AND current_date < (v_emp + interval '6 months')::date THEN
    SELECT count(*) INTO v_wdays FROM generate_series(v_emp, current_date, interval '1 day') g(d) WHERE extract(isodow FROM g.d) <= coalesce(v_wd, 5);
    v_f := CASE WHEN v_annual > 0 THEN least(1, round(floor(v_wdays / 26.0) / v_annual, 4)) ELSE 1 END;
  END IF;
  -- Leave taken uses carried days first.
  IF v_car > 0 AND v_car_exp IS NOT NULL AND current_date > v_car_exp THEN
    SELECT coalesce(sum(r.total_days), 0) INTO v_appr_until FROM public.leave_requests r
     WHERE r.employee_id = p_employee_id AND r.status = 'approved' AND lower(trim(r.leave_type)) = lower(trim(p_leave_type))
       AND r.start_date BETWEEN ys AND v_car_exp;
    v_from_car := least(v_car, v_ub + v_appr_until);
  ELSE
    v_from_car := v_car;
  END IF;
  annual_days := v_annual; factor := v_f; entitled := round(v_annual * v_f, 2);
  carried := v_car; carried_expires_on := v_car_exp; carried_eff := v_from_car;
  used_before := v_ub; approved := v_appr; used := round(v_ub + v_appr, 2);
  remaining := round(v_annual * v_f + v_from_car - v_ub - v_appr, 2);
  expires_on := b.expires_on; has_row := b.id IS NOT NULL; year_start := ys; year_end := ye;
  RETURN NEXT;
END $function$;

-- Year (or sick cycle) end: carry over by the company's rules, then start the new period.
CREATE OR REPLACE FUNCTION public._leave_rollover(p_employee_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE b public.employee_leave_balances; ys date; pys date; pye date; v_rules jsonb; v_rule jsonb; v_appr numeric;
  v_appr_until numeric; v_car_eff numeric; v_rem numeric; v_max numeric; v_months int; v_new numeric; v_exp date; i int;
BEGIN
  SELECT coalesce(cs.leave_settings->'leave_rules', '{}'::jsonb) INTO v_rules
    FROM public.employees e LEFT JOIN public.company_settings cs ON cs.company_id = e.company_id WHERE e.id = p_employee_id;
  FOR b IN SELECT * FROM public.employee_leave_balances WHERE employee_id = p_employee_id LOOP
    SELECT y.year_start INTO ys FROM public._leave_period_for(p_employee_id, b.leave_type) y;
    IF b.year_start IS NULL THEN
      UPDATE public.employee_leave_balances SET year_start = ys WHERE id = b.id;
      CONTINUE;
    END IF;
    i := 0;
    WHILE b.year_start < ys AND i < 6 LOOP
      i := i + 1;
      pys := b.year_start;
      SELECT y.year_end INTO pye FROM public._leave_period_for(p_employee_id, b.leave_type, pys) y;
      IF pye IS NULL OR pye < pys THEN pye := (pys + interval '1 year' - interval '1 day')::date; END IF;
      SELECT coalesce(sum(r.total_days), 0) INTO v_appr FROM public.leave_requests r
       WHERE r.employee_id = p_employee_id AND r.status = 'approved' AND lower(trim(r.leave_type)) = lower(trim(b.leave_type))
         AND r.start_date BETWEEN pys AND pye;
      v_car_eff := coalesce(b.carried_days, 0);
      IF v_car_eff > 0 AND b.carried_expires_on IS NOT NULL AND b.carried_expires_on < pye THEN
        SELECT coalesce(sum(r.total_days), 0) INTO v_appr_until FROM public.leave_requests r
         WHERE r.employee_id = p_employee_id AND r.status = 'approved' AND lower(trim(r.leave_type)) = lower(trim(b.leave_type))
           AND r.start_date BETWEEN pys AND b.carried_expires_on;
        v_car_eff := least(v_car_eff, b.used_before + v_appr_until);
      END IF;
      v_rem := greatest(0, public._leave_entitlement(p_employee_id, b.leave_type, b.annual_days) + v_car_eff - b.used_before - v_appr);
      v_rule := v_rules->b.leave_type;
      v_max := CASE WHEN (v_rule->>'carry_max') ~ '^\d+(\.\d+)?$' THEN (v_rule->>'carry_max')::numeric ELSE 0 END;
      v_months := CASE WHEN (v_rule->>'carry_expire_months') ~ '^\d+$' THEN (v_rule->>'carry_expire_months')::int END;
      IF b.expires_on IS NOT NULL AND b.expires_on > pye THEN
        -- HR set these days to last past the year end: they all carry over until that date.
        v_new := v_rem; v_exp := b.expires_on;
      ELSE
        v_new := least(v_rem, v_max);
        v_exp := CASE WHEN v_months IS NULL THEN NULL ELSE (pye + make_interval(months => v_months))::date END;
      END IF;
      UPDATE public.employee_leave_balances
         SET carried_days = least(round(v_new, 2), 366), carried_expires_on = CASE WHEN v_new > 0 THEN v_exp END,
             used_before = 0, expires_on = NULL, year_start = pye + 1, updated_at = now()
       WHERE id = b.id
       RETURNING * INTO b;
    END LOOP;
  END LOOP;
END $function$;

CREATE OR REPLACE FUNCTION public.hr_leave_summary(p_company_id uuid, p_employee_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(employee_id uuid, leave_type text, annual_days numeric, factor numeric, entitled numeric, carried numeric, carried_expires_on date, carried_eff numeric, used_before numeric, approved numeric, used numeric, remaining numeric, expires_on date, has_row boolean, year_start date, year_end date)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
DECLARE r record;
BEGIN
  IF auth.uid() IS NULL OR NOT public.role_is_hr_or_above(public.get_my_role(p_company_id)) THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  FOR r IN SELECT DISTINCT b.employee_id AS eid FROM public.employee_leave_balances b
            WHERE b.company_id = p_company_id AND (p_employee_id IS NULL OR b.employee_id = p_employee_id)
              AND (b.year_start IS NULL OR b.year_start < (SELECT y.year_start FROM public._leave_period_for(b.employee_id, b.leave_type) y)) LOOP
    PERFORM public._leave_rollover(r.eid);
    PERFORM public._sync_employee_leave_columns(r.eid);
  END LOOP;
  RETURN QUERY
  SELECT e.id, t.lt, x.annual_days, x.factor, x.entitled, x.carried, x.carried_expires_on, x.carried_eff, x.used_before,
         x.approved, x.used, x.remaining, x.expires_on, x.has_row, x.year_start, x.year_end
    FROM public.employees e
    CROSS JOIN LATERAL (SELECT lt FROM public._leave_types_on(p_company_id) lt) t
    CROSS JOIN LATERAL public._leave_balance(e.id, t.lt) x
   WHERE e.company_id = p_company_id AND e.is_active AND (p_employee_id IS NULL OR e.id = p_employee_id);
END $function$;

CREATE OR REPLACE FUNCTION public.hr_save_leave_settings(p_company_id uuid, p_patch jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE k text; v jsonb; r record; rk text; rv jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT public.role_is_hr_or_above(public.get_my_role(p_company_id)) THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  IF jsonb_typeof(p_patch) <> 'object' THEN RAISE EXCEPTION 'Settings must be an object'; END IF;
  FOR k, v IN SELECT key, value FROM jsonb_each(p_patch) LOOP
    IF k = 'leave_year_mode' THEN
      IF v #>> '{}' NOT IN ('calendar', 'company', 'employee') THEN RAISE EXCEPTION 'Unknown leave year'; END IF;
    ELSIF k = 'leave_year_start' THEN
      IF NOT (v #>> '{}' ~ '^(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$') THEN RAISE EXCEPTION 'Leave year start must look like 07-01'; END IF;
    ELSIF k = 'custom_leave_types' THEN
      IF jsonb_typeof(v) <> 'array' OR jsonb_array_length(v) > 20 THEN RAISE EXCEPTION 'At most 20 additional leave types'; END IF;
    ELSIF k = 'disabled_leave_types' THEN
      IF jsonb_typeof(v) <> 'array' OR jsonb_array_length(v) > 40 THEN RAISE EXCEPTION 'Bad list of switched-off leave types'; END IF;
    ELSIF k = 'accrual_mode' THEN
      IF v #>> '{}' NOT IN ('upfront', 'monthly') THEN RAISE EXCEPTION 'Unknown build-up option'; END IF;
    ELSIF k = 'new_starter_mode' THEN
      IF v #>> '{}' NOT IN ('prorata', 'full') THEN RAISE EXCEPTION 'Unknown new starter option'; END IF;
    ELSIF k IN ('allow_negative', 'show_balances_to_employees', 'maternity_paid') THEN
      IF jsonb_typeof(v) <> 'boolean' THEN RAISE EXCEPTION '% must be true or false', k; END IF;
    ELSIF k = 'min_notice_days' THEN
      IF NOT ((v #>> '{}') ~ '^\d+$') OR (v #>> '{}')::int > 365 THEN RAISE EXCEPTION 'Notice must be 0 to 365 days'; END IF;
    ELSIF k = 'leave_rules' THEN
      IF jsonb_typeof(v) <> 'object' THEN RAISE EXCEPTION 'Leave rules must be an object'; END IF;
      FOR rk, rv IN SELECT key, value FROM jsonb_each(v) LOOP
        IF jsonb_typeof(rv) <> 'object'
           OR (rv ? 'carry_max' AND jsonb_typeof(rv->'carry_max') <> 'null' AND NOT ((rv->>'carry_max') ~ '^\d+(\.\d+)?$' AND (rv->>'carry_max')::numeric <= 366))
           OR (rv ? 'carry_expire_months' AND jsonb_typeof(rv->'carry_expire_months') <> 'null' AND NOT ((rv->>'carry_expire_months') ~ '^\d+$' AND (rv->>'carry_expire_months')::int <= 36)) THEN
          RAISE EXCEPTION 'Carry over for % must be 0 to 366 days and expire within 36 months', rk;
        END IF;
      END LOOP;
    ELSIF k ~ '_days$' THEN
      IF jsonb_typeof(v) NOT IN ('number', 'string') OR NOT ((v #>> '{}') ~ '^\d+$') OR (v #>> '{}')::int > 366 THEN
        RAISE EXCEPTION 'Leave days must be whole numbers from 0 to 366';
      END IF;
    ELSE
      RAISE EXCEPTION 'Unknown leave setting %', k;
    END IF;
  END LOOP;
  INSERT INTO public.company_settings (company_id, leave_settings) VALUES (p_company_id, p_patch)
  ON CONFLICT (company_id) DO UPDATE SET leave_settings = coalesce(public.company_settings.leave_settings, '{}'::jsonb) || EXCLUDED.leave_settings,
    updated_at = now();
  IF p_patch ? 'leave_year_mode' OR p_patch ? 'leave_year_start' THEN
    UPDATE public.employee_leave_balances b
       SET year_start = (SELECT y.year_start FROM public._leave_period_for(b.employee_id, b.leave_type) y)
     WHERE b.company_id = p_company_id;
  END IF;
  -- Carry over needs a balance per person to remember last year: create the missing ones (with that person's days).
  IF p_patch ? 'leave_rules' THEN
    INSERT INTO public.employee_leave_balances (company_id, employee_id, leave_type, annual_days, used_before, year_start, updated_by)
    SELECT p_company_id, e.id, rk2, public._leave_entitlement(e.id, rk2, NULL), 0, (SELECT y.year_start FROM public._leave_period_for(e.id, rk2) y), auth.uid()
      FROM public.employees e, jsonb_each(p_patch->'leave_rules') AS lr(rk2, rv2)
     WHERE e.company_id = p_company_id AND e.is_active
       AND (rv2->>'carry_max') ~ '^\d+(\.\d+)?$' AND (rv2->>'carry_max')::numeric > 0
    ON CONFLICT (employee_id, leave_type) DO NOTHING;
  END IF;
  FOR r IN SELECT DISTINCT b.employee_id FROM public.employee_leave_balances b WHERE b.company_id = p_company_id LOOP
    PERFORM public._sync_employee_leave_columns(r.employee_id);
  END LOOP;
END $function$;

-- Sick leave balances move to the 36-month cycle (the days HR entered as used are kept).
UPDATE public.employee_leave_balances b
   SET year_start = (SELECT y.year_start FROM public._leave_period_for(b.employee_id, b.leave_type) y)
 WHERE lower(trim(b.leave_type)) = 'sick leave';

DO $mig$
DECLARE r record;
BEGIN
  FOR r IN SELECT DISTINCT employee_id FROM public.employee_leave_balances LOOP
    PERFORM public._sync_employee_leave_columns(r.employee_id);
  END LOOP;
END $mig$;
