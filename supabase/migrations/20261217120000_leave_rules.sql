-- Leave settings Part 2: carry over unused days into the next leave year (with an expiry),
-- annual leave that builds up monthly, rules for applying, and balances for employees in the app.
-- A daily job rolls balances into the new leave year and keeps the payslip figures current.

ALTER TABLE public.employee_leave_balances
  ADD COLUMN IF NOT EXISTS carried_days numeric NOT NULL DEFAULT 0 CHECK (carried_days >= 0 AND carried_days <= 366),
  ADD COLUMN IF NOT EXISTS carried_expires_on date;

-- Company days per year for a leave type (same keys the app uses).
CREATE OR REPLACE FUNCTION public._leave_default_days(p_company_id uuid, p_leave_type text)
RETURNS numeric LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE ls jsonb; v_key text; v_dflt numeric; v_val text; c jsonb;
BEGIN
  SELECT coalesce(leave_settings, '{}'::jsonb) INTO ls FROM public.company_settings WHERE company_id = p_company_id;
  ls := coalesce(ls, '{}'::jsonb);
  SELECT k, d INTO v_key, v_dflt FROM (VALUES
    ('annual leave', 'annual_leave_days', 15), ('sick leave', 'sick_leave_days', 10),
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
END $$;
REVOKE EXECUTE ON FUNCTION public._leave_default_days(uuid, text) FROM PUBLIC, anon, authenticated;

-- Leave types that are on for a company (Unpaid Leave left out: it has no limit).
CREATE OR REPLACE FUNCTION public._leave_types_on(p_company_id uuid)
RETURNS SETOF text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  WITH ls AS (SELECT coalesce((SELECT leave_settings FROM public.company_settings WHERE company_id = p_company_id), '{}'::jsonb) AS s),
  off AS (SELECT lower(x) AS n FROM ls, jsonb_array_elements_text(CASE WHEN jsonb_typeof(s->'disabled_leave_types') = 'array' THEN s->'disabled_leave_types' ELSE '[]'::jsonb END) x),
  t AS (
    SELECT n, o FROM (VALUES ('Annual Leave', 1), ('Sick Leave', 2), ('Family Responsibility', 3), ('Maternity Leave', 4), ('Paternity Leave', 5), ('Study Leave', 6)) v(n, o)
    UNION ALL
    SELECT c->>'name', 100 FROM ls, jsonb_array_elements(CASE WHEN jsonb_typeof(s->'custom_leave_types') = 'array' THEN s->'custom_leave_types' ELSE '[]'::jsonb END) c
  )
  SELECT t.n FROM t WHERE t.n IS NOT NULL AND lower(t.n) NOT IN (SELECT n FROM off) ORDER BY t.o, t.n
$$;
REVOKE EXECUTE ON FUNCTION public._leave_types_on(uuid) FROM PUBLIC, anon, authenticated;

-- Share of the year's annual leave this person has so far (monthly build-up, or pro rata for new starters).
CREATE OR REPLACE FUNCTION public._leave_accrual_factor(p_employee_id uuid, p_leave_type text, p_ys date, p_ye date)
RETURNS numeric LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_mode text; v_emp date; v_start date; v_age interval; v_months int;
BEGIN
  IF lower(trim(p_leave_type)) <> 'annual leave' THEN RETURN 1; END IF;
  SELECT coalesce(cs.leave_settings->>'accrual_mode', 'upfront'), e.employment_date INTO v_mode, v_emp
    FROM public.employees e LEFT JOIN public.company_settings cs ON cs.company_id = e.company_id WHERE e.id = p_employee_id;
  v_start := greatest(p_ys, coalesce(v_emp, p_ys));
  IF v_start > p_ye THEN RETURN 0; END IF;
  IF v_mode = 'monthly' THEN
    IF current_date < v_start THEN RETURN 0; END IF;
    v_age := age(least(current_date, p_ye) + 1, v_start);
    v_months := extract(year FROM v_age)::int * 12 + extract(month FROM v_age)::int;
    RETURN least(1, round(v_months / 12.0, 4));
  END IF;
  -- All at the start of the year; someone who starts later gets the share of the year left.
  RETURN round((p_ye - v_start + 1)::numeric / (p_ye - p_ys + 1), 4);
END $$;
REVOKE EXECUTE ON FUNCTION public._leave_accrual_factor(uuid, text, date, date) FROM PUBLIC, anon, authenticated;

-- One person's balance for one leave type, today.
CREATE OR REPLACE FUNCTION public._leave_balance(p_employee_id uuid, p_leave_type text)
RETURNS TABLE (annual_days numeric, factor numeric, entitled numeric, carried numeric, carried_expires_on date,
               carried_eff numeric, used_before numeric, approved numeric, used numeric, remaining numeric,
               expires_on date, has_row boolean, year_start date, year_end date)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
#variable_conflict use_variable
DECLARE b public.employee_leave_balances; v_company uuid; ys date; ye date; v_annual numeric; v_ub numeric; v_car numeric;
  v_car_exp date; v_appr numeric; v_appr_until numeric; v_from_car numeric; v_f numeric;
BEGIN
  SELECT company_id INTO v_company FROM public.employees WHERE id = p_employee_id;
  SELECT y.year_start, y.year_end INTO ys, ye FROM public._leave_year_for(p_employee_id) y;
  SELECT * INTO b FROM public.employee_leave_balances x WHERE x.employee_id = p_employee_id AND lower(trim(x.leave_type)) = lower(trim(p_leave_type));
  v_annual := coalesce(b.annual_days, public._leave_default_days(v_company, p_leave_type));
  v_ub := CASE WHEN b.id IS NOT NULL AND b.year_start IS NOT DISTINCT FROM ys THEN b.used_before ELSE 0 END;
  v_car := CASE WHEN b.id IS NOT NULL AND b.year_start IS NOT DISTINCT FROM ys THEN coalesce(b.carried_days, 0) ELSE 0 END;
  v_car_exp := CASE WHEN v_car > 0 THEN b.carried_expires_on END;
  v_appr := public._leave_approved_days(p_employee_id, p_leave_type);
  v_f := public._leave_accrual_factor(p_employee_id, p_leave_type, ys, ye);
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
END $$;
REVOKE EXECUTE ON FUNCTION public._leave_balance(uuid, text) FROM PUBLIC, anon, authenticated;

-- Move a person's balances into the new leave year once the old one has ended (carry over per the rules).
CREATE OR REPLACE FUNCTION public._leave_rollover(p_employee_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE b public.employee_leave_balances; ys date; pys date; pye date; v_rules jsonb; v_rule jsonb; v_appr numeric;
  v_appr_until numeric; v_car_eff numeric; v_rem numeric; v_max numeric; v_months int; v_new numeric; v_exp date; i int;
BEGIN
  SELECT y.year_start INTO ys FROM public._leave_year_for(p_employee_id) y;
  SELECT coalesce(cs.leave_settings->'leave_rules', '{}'::jsonb) INTO v_rules
    FROM public.employees e LEFT JOIN public.company_settings cs ON cs.company_id = e.company_id WHERE e.id = p_employee_id;
  FOR b IN SELECT * FROM public.employee_leave_balances WHERE employee_id = p_employee_id AND (year_start IS NULL OR year_start < ys) LOOP
    IF b.year_start IS NULL THEN
      UPDATE public.employee_leave_balances SET year_start = ys WHERE id = b.id;
      CONTINUE;
    END IF;
    i := 0;
    WHILE b.year_start < ys AND i < 6 LOOP
      i := i + 1;
      pys := b.year_start;
      pye := (pys + interval '1 year' - interval '1 day')::date;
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
      v_rem := greatest(0, b.annual_days + v_car_eff - b.used_before - v_appr);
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
END $$;
REVOKE EXECUTE ON FUNCTION public._leave_rollover(uuid) FROM PUBLIC, anon, authenticated;

-- Payslip columns from the balances (annual expiry: HR's date, else when carried days expire).
CREATE OR REPLACE FUNCTION public._sync_employee_leave_columns(p_employee_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE a record; s record;
BEGIN
  SELECT * INTO a FROM public._leave_balance(p_employee_id, 'Annual Leave');
  SELECT * INTO s FROM public._leave_balance(p_employee_id, 'Sick Leave');
  UPDATE public.employees SET
    paid_leave_balance = CASE WHEN a.has_row THEN a.remaining END,
    paid_leave_expires_on = CASE WHEN a.has_row THEN coalesce(a.expires_on, CASE WHEN a.carried_eff > 0 THEN a.carried_expires_on END) END,
    sick_leave_balance = CASE WHEN s.has_row THEN s.remaining END
  WHERE id = p_employee_id;
END $$;

-- Daily: new leave year roll-over, monthly build-up and expiries reach the payslip figures.
CREATE OR REPLACE FUNCTION public.leave_daily_refresh()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r record; v_n integer := 0;
BEGIN
  FOR r IN SELECT DISTINCT employee_id FROM public.employee_leave_balances LOOP
    PERFORM public._leave_rollover(r.employee_id);
    PERFORM public._sync_employee_leave_columns(r.employee_id);
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END $$;
REVOKE EXECUTE ON FUNCTION public.leave_daily_refresh() FROM PUBLIC, anon, authenticated;

-- HR view: every active employee x every leave type that is on.
DROP FUNCTION IF EXISTS public.hr_leave_summary(uuid, uuid);
CREATE FUNCTION public.hr_leave_summary(p_company_id uuid, p_employee_id uuid DEFAULT NULL)
RETURNS TABLE (employee_id uuid, leave_type text, annual_days numeric, factor numeric, entitled numeric, carried numeric,
               carried_expires_on date, carried_eff numeric, used_before numeric, approved numeric, used numeric,
               remaining numeric, expires_on date, has_row boolean, year_start date, year_end date)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
#variable_conflict use_column
DECLARE r record;
BEGIN
  IF auth.uid() IS NULL OR NOT public.role_is_hr_or_above(public.get_my_role(p_company_id)) THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  FOR r IN SELECT DISTINCT b.employee_id AS eid FROM public.employee_leave_balances b
            WHERE b.company_id = p_company_id AND (p_employee_id IS NULL OR b.employee_id = p_employee_id)
              AND (b.year_start IS NULL OR b.year_start < (SELECT y.year_start FROM public._leave_year_for(b.employee_id) y)) LOOP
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
END $$;
REVOKE EXECUTE ON FUNCTION public.hr_leave_summary(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hr_leave_summary(uuid, uuid) TO authenticated;

-- Employee app: my own balances (if the company shows them) and the rules for applying.
CREATE OR REPLACE FUNCTION public.employee_get_my_leave_balances(p_company_id uuid, p_employee_id uuid, p_session_token text)
RETURNS json LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE ls jsonb;
BEGIN
  PERFORM public._assert_worker_access(p_company_id, p_employee_id, p_session_token);
  IF NOT EXISTS (SELECT 1 FROM public.employees WHERE id = p_employee_id AND company_id = p_company_id AND is_active) THEN
    RAISE EXCEPTION 'Employee not found in company';
  END IF;
  SELECT coalesce(leave_settings, '{}'::jsonb) INTO ls FROM public.company_settings WHERE company_id = p_company_id;
  ls := coalesce(ls, '{}'::jsonb);
  RETURN json_build_object(
    'show', coalesce((ls->>'show_balances_to_employees')::boolean, true),
    'allow_negative', coalesce((ls->>'allow_negative')::boolean, false),
    'min_notice_days', CASE WHEN (ls->>'min_notice_days') ~ '^\d+$' THEN (ls->>'min_notice_days')::int ELSE 0 END,
    'balances', CASE WHEN coalesce((ls->>'show_balances_to_employees')::boolean, true) THEN (
      SELECT coalesce(json_agg(json_build_object('leave_type', t.lt, 'annual', x.annual_days, 'entitled', x.entitled,
        'carried', x.carried_eff, 'carried_expires_on', x.carried_expires_on, 'used', x.used, 'remaining', x.remaining,
        'expires_on', x.expires_on, 'year_start', x.year_start, 'year_end', x.year_end)), '[]'::json)
        FROM public._leave_types_on(p_company_id) t(lt) CROSS JOIN LATERAL public._leave_balance(p_employee_id, t.lt) x)
      ELSE '[]'::json END);
END $$;
REVOKE EXECUTE ON FUNCTION public.employee_get_my_leave_balances(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.employee_get_my_leave_balances(uuid, uuid, text) TO anon, authenticated;

-- Leave settings: also accept the Part 2 rules.
CREATE OR REPLACE FUNCTION public.hr_save_leave_settings(p_company_id uuid, p_patch jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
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
    ELSIF k IN ('allow_negative', 'show_balances_to_employees') THEN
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
       SET year_start = (SELECT y.year_start FROM public._leave_year_for(b.employee_id) y)
     WHERE b.company_id = p_company_id;
  END IF;
  -- Carry over needs a balance per person to remember last year: create the missing ones.
  IF p_patch ? 'leave_rules' THEN
    INSERT INTO public.employee_leave_balances (company_id, employee_id, leave_type, annual_days, used_before, year_start, updated_by)
    SELECT p_company_id, e.id, rk2, public._leave_default_days(p_company_id, rk2), 0, (SELECT y.year_start FROM public._leave_year_for(e.id) y), auth.uid()
      FROM public.employees e, jsonb_each(p_patch->'leave_rules') AS lr(rk2, rv2)
     WHERE e.company_id = p_company_id AND e.is_active
       AND (rv2->>'carry_max') ~ '^\d+(\.\d+)?$' AND (rv2->>'carry_max')::numeric > 0
    ON CONFLICT (employee_id, leave_type) DO NOTHING;
  END IF;
  FOR r IN SELECT DISTINCT b.employee_id FROM public.employee_leave_balances b WHERE b.company_id = p_company_id LOOP
    PERFORM public._sync_employee_leave_columns(r.employee_id);
  END LOOP;
END $$;

-- Run every night at 00:35 UTC (02:35 in South Africa).
SELECT cron.schedule('leave_daily_refresh', '35 0 * * *', 'SELECT public.leave_daily_refresh()');
