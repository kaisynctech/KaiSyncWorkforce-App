-- Clock reminders only for people who are required to clock in (29 Dec 2026).
-- 1. clock_reminders_due skips employees set to "Required to clock in: No" (employees.pay_full_monthly_salary).
--    Only change to the live function: one extra line in the WHERE.
-- 2. employee_clock_required: lets the worker's own phone ask whether reminders apply to them,
--    so the "Clock reminders are required" bar and the notification ask are not shown to them.
-- Undo: maintenance/20261229120000_clock_reminders_required_only_UNDO.sql

CREATE OR REPLACE FUNCTION public.clock_reminders_due()
 RETURNS TABLE(log_id bigint, employee_id uuid, kind text, title text, body text, url text, subs jsonb)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
DECLARE r record; h record; v_tz text; v_day date; v_now int; v_first_in timestamptz; v_last record; v_in int;
  v_expected int; v_kind text; v_title text; v_body text; v_url text; v_n int; v_id bigint; v_start text;
BEGIN
  FOR r IN
    SELECT e.id AS emp, e.company_id, e.shift_template_id,
      coalesce(s.enabled, false) AS enabled, coalesce(s.first_after_min, 15) AS first_m, coalesce(s.second_after_min, 60) AS second_m,
      coalesce(s.still_after_min, 15) AS still_m, coalesce(s.repeat_min, 60) AS repeat_m,
      coalesce(s.before_start_min, 5) AS before_m, coalesce(s.at_start, true) AS at_start
    FROM public.employees e
    LEFT JOIN public.clock_reminder_settings s ON s.company_id = e.company_id
    WHERE e.is_active AND e.shift_template_id IS NOT NULL
      AND NOT coalesce(e.pay_full_monthly_salary, false)   -- "Required to clock in: No": no clock reminders (29 Dec 2026)
      AND EXISTS (SELECT 1 FROM public.push_subscriptions ps WHERE ps.employee_id = e.id)
  LOOP
    CONTINUE WHEN NOT r.enabled;
    v_tz := public._company_tz(r.company_id);
    v_day := (now() AT TIME ZONE v_tz)::date;
    v_now := extract(hour FROM now() AT TIME ZONE v_tz)::int * 60 + extract(minute FROM now() AT TIME ZONE v_tz)::int;
    SELECT * INTO h FROM public._shift_hours_on(r.shift_template_id, v_day);
    CONTINUE WHEN h.start_min IS NULL;
    CONTINUE WHEN EXISTS (SELECT 1 FROM public.leave_requests l WHERE l.employee_id = r.emp AND l.status = 'approved' AND l.start_date <= v_day AND l.end_date >= v_day);
    CONTINUE WHEN EXISTS (SELECT 1 FROM public.attendance_day_marks m WHERE m.employee_id = r.emp AND m.day = v_day);

    SELECT min(p.date_time) INTO v_first_in FROM public.time_punches p
     WHERE p.employee_id = r.emp AND p.type = 'in' AND (p.date_time AT TIME ZONE v_tz)::date = v_day;
    SELECT p.type, p.date_time INTO v_last FROM public.time_punches p
     WHERE p.employee_id = r.emp AND p.date_time > now() - interval '2 days' ORDER BY p.date_time DESC, p.created_at DESC LIMIT 1;
    v_kind := NULL;
    v_start := to_char(make_time(h.start_min / 60 % 24, h.start_min % 60, 0), 'HH24:MI');

    IF v_first_in IS NULL THEN
      IF v_last.type = 'in' THEN CONTINUE; END IF;   -- still in from yesterday: the midnight close handles it
      IF v_now >= h.start_min + r.second_m THEN v_kind := 'not_in_2';
      ELSIF v_now >= h.start_min + r.first_m THEN v_kind := 'not_in_1';
      ELSIF r.at_start AND v_now >= h.start_min THEN v_kind := 'start_in';
      ELSIF r.before_m > 0 AND v_now >= h.start_min - r.before_m AND v_now < h.start_min THEN v_kind := 'soon_in';
      END IF;
      -- don't send the first one if it's already time for the second
      IF v_kind = 'not_in_2' AND NOT EXISTS (SELECT 1 FROM public.clock_reminders_sent x WHERE x.employee_id = r.emp AND x.day = v_day AND x.kind = 'not_in_1') THEN
        v_kind := 'not_in_1';
      END IF;
      v_url := '/dashboard/employee/overview';
      IF v_kind = 'soon_in' THEN
        v_title := 'Your shift starts at ' || v_start;
        v_body := 'Remember to clock in when you get there.';
      ELSIF v_kind = 'start_in' THEN
        v_title := 'Time to clock in';
        v_body := 'Your shift starts now (' || v_start || '). Tap to clock in.';
      ELSE
        v_title := 'You haven''t clocked in';
        v_body := 'Your shift started at ' || v_start || '. Tap to clock in.';
      END IF;
    ELSIF v_last.type = 'in' THEN
      CONTINUE WHEN EXISTS (SELECT 1 FROM public.clock_still_working w WHERE w.employee_id = r.emp AND w.day = v_day AND w.until > now());
      v_in := extract(hour FROM v_first_in AT TIME ZONE v_tz)::int * 60 + extract(minute FROM v_first_in AT TIME ZONE v_tz)::int;
      v_expected := greatest(h.end_min, v_in + (h.end_min - h.start_min));
      IF v_now >= v_expected + r.still_m THEN
        v_n := (v_now - (v_expected + r.still_m)) / r.repeat_m + 1;
        v_kind := 'still_in_' || v_n;
        v_title := 'Still clocked in';
        v_body := 'Your shift ended at ' || to_char(make_time(v_expected / 60 % 24, v_expected % 60, 0), 'HH24:MI') || '. Did you leave?';
        v_url := '/dashboard/employee/overview?clock=ask';
      END IF;
    END IF;
    CONTINUE WHEN v_kind IS NULL;

    INSERT INTO public.clock_reminders_sent (company_id, employee_id, day, kind, phones)
    VALUES (r.company_id, r.emp, v_day, v_kind, (SELECT count(*) FROM public.push_subscriptions ps WHERE ps.employee_id = r.emp))
    ON CONFLICT (employee_id, day, kind) DO NOTHING
    RETURNING id INTO v_id;
    CONTINUE WHEN v_id IS NULL;
    log_id := v_id; employee_id := r.emp; kind := v_kind; title := v_title; body := v_body; url := v_url;
    subs := (SELECT jsonb_agg(jsonb_build_object('endpoint', ps.endpoint, 'p256dh', ps.p256dh, 'auth', ps.auth))
               FROM public.push_subscriptions ps WHERE ps.employee_id = r.emp);
    RETURN NEXT;
  END LOOP;
END $function$;

CREATE OR REPLACE FUNCTION public.employee_clock_required(p_company_id uuid, p_employee_id uuid, p_session_token text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  PERFORM public._assert_worker_access(p_company_id, p_employee_id, p_session_token);
  RETURN NOT coalesce((SELECT e.pay_full_monthly_salary FROM public.employees e
                        WHERE e.id = p_employee_id AND e.company_id = p_company_id), false);
END $function$;

REVOKE ALL ON FUNCTION public.employee_clock_required(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.employee_clock_required(uuid, uuid, text) TO anon, authenticated, service_role;
