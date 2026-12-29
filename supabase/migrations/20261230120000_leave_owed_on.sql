-- Annual leave owed on a person's last day, for the final payslip (30 Dec 2026). BCEA s40: on termination the employer
-- pays leave not taken, including leave built up in the incomplete leave year. Uses the company's leave rules:
-- * Leave year: the one that contains the last day (company / employee / calendar year, as set).
-- * Built up this leave year, up to the last day: "monthly" build-up = completed months / 12; "all at the start" =
--   the share of the year worked up to the last day (days), so nobody is paid for days after they left.
-- * Carried days from last year still count unless they expired before the last day (then only what was used of them).
-- * Taken: days entered as taken before KaiSync this year + approved leave starting on or before the last day.
-- Read-only (apart from the normal yearly roll-over KaiSync already does). HR / owner only. Works for people who left.
-- Undo: 20261230120000_leave_owed_on_UNDO.sql

CREATE OR REPLACE FUNCTION public.hr_annual_leave_owed(p_employee_id uuid, p_last_day date)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  e public.employees; b public.employee_leave_balances; ys date; ye date; v_mode text; v_start date;
  v_annual numeric; v_share numeric; v_age interval; v_months int; v_earned numeric; v_ub numeric := 0; v_car numeric := 0;
  v_car_exp date; v_taken numeric; v_taken_until_exp numeric; v_car_eff numeric; v_owed numeric;
BEGIN
  SELECT * INTO e FROM public.employees WHERE id = p_employee_id;
  IF e.id IS NULL OR NOT public._payroll_hr_allowed(e.company_id) THEN RAISE EXCEPTION 'NOT_ALLOWED' USING ERRCODE = '42501'; END IF;
  IF p_last_day IS NULL THEN RAISE EXCEPTION 'BAD_DATE'; END IF;
  PERFORM public._leave_rollover(e.id);

  SELECT y.year_start, y.year_end INTO ys, ye FROM public._leave_year_for(e.id, p_last_day) y;
  SELECT * INTO b FROM public.employee_leave_balances x WHERE x.employee_id = e.id AND lower(trim(x.leave_type)) = 'annual leave';
  v_annual := public._leave_entitlement(e.id, 'Annual Leave', b.annual_days);
  SELECT coalesce(cs.leave_settings->>'accrual_mode', 'upfront') INTO v_mode FROM public.company_settings cs WHERE cs.company_id = e.company_id;
  v_mode := coalesce(v_mode, 'upfront');
  v_start := greatest(ys, coalesce(e.employment_date, ys));

  IF v_start > p_last_day THEN v_share := 0;
  ELSIF v_mode = 'monthly' THEN
    v_age := age(least(p_last_day, ye) + 1, v_start);
    v_months := extract(year FROM v_age)::int * 12 + extract(month FROM v_age)::int;
    v_share := least(1, round(v_months / 12.0, 4));
  ELSE
    v_share := least(1, round((least(p_last_day, ye) - v_start + 1)::numeric / (ye - ys + 1), 4));
  END IF;
  v_earned := round(v_annual * v_share, 2);

  IF b.id IS NOT NULL AND b.year_start IS NOT DISTINCT FROM ys THEN
    v_ub := coalesce(b.used_before, 0); v_car := coalesce(b.carried_days, 0); v_car_exp := CASE WHEN v_car > 0 THEN b.carried_expires_on END;
  END IF;
  SELECT coalesce(sum(r.total_days), 0) INTO v_taken FROM public.leave_requests r
   WHERE r.employee_id = e.id AND r.status = 'approved' AND lower(trim(r.leave_type)) = 'annual leave' AND r.start_date BETWEEN ys AND p_last_day;
  IF v_car > 0 AND v_car_exp IS NOT NULL AND p_last_day > v_car_exp THEN
    SELECT coalesce(sum(r.total_days), 0) INTO v_taken_until_exp FROM public.leave_requests r
     WHERE r.employee_id = e.id AND r.status = 'approved' AND lower(trim(r.leave_type)) = 'annual leave' AND r.start_date BETWEEN ys AND v_car_exp;
    v_car_eff := least(v_car, v_ub + v_taken_until_exp);
  ELSE
    v_car_eff := v_car;
  END IF;
  v_owed := greatest(0, round(v_earned + v_car_eff - v_ub - v_taken, 2));

  RETURN jsonb_build_object('last_day', p_last_day, 'year_start', ys, 'year_end', ye, 'mode', v_mode, 'annual_days', v_annual,
    'share', v_share, 'earned', v_earned, 'carried', v_car_eff, 'carried_expired', v_car > 0 AND v_car_exp IS NOT NULL AND p_last_day > v_car_exp,
    'used_before', v_ub, 'taken', v_taken, 'owed', v_owed, 'work_days_weekly', CASE WHEN e.work_days_weekly BETWEEN 1 AND 7 THEN e.work_days_weekly ELSE 5 END);
END $$;
REVOKE ALL ON FUNCTION public.hr_annual_leave_owed(uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hr_annual_leave_owed(uuid, date) TO authenticated, service_role;
