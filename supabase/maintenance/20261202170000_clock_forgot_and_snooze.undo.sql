-- Undo 20261202170000: Still working stops reminders for the day again; no "I forgot to clock out".
BEGIN;
DROP FUNCTION IF EXISTS public.employee_forgot_clock_out(uuid, uuid, text, text, text, double precision, double precision);
DROP FUNCTION IF EXISTS public.employee_shift_status(uuid, uuid, text);
CREATE OR REPLACE FUNCTION public.employee_still_working(p_company_id uuid, p_employee_id uuid, p_session_token text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
BEGIN
  PERFORM public._assert_worker_access(p_company_id, p_employee_id, p_session_token);
  INSERT INTO public.clock_still_working (employee_id, day, company_id)
  VALUES (p_employee_id, (now() AT TIME ZONE public._company_tz(p_company_id))::date, p_company_id)
  ON CONFLICT (employee_id, day) DO UPDATE SET set_at = now();
END $function$;

CREATE OR REPLACE FUNCTION public.clock_reminders_due()
RETURNS TABLE (log_id bigint, employee_id uuid, kind text, title text, body text, url text, subs jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
#variable_conflict use_column
DECLARE r record; h record; v_tz text; v_day date; v_now int; v_first_in timestamptz; v_last record; v_in int;
  v_expected int; v_kind text; v_title text; v_body text; v_url text; v_n int; v_id bigint;
BEGIN
  FOR r IN
    SELECT e.id AS emp, e.company_id, e.shift_template_id,
      coalesce(s.enabled, false) AS enabled, coalesce(s.first_after_min, 15) AS first_m, coalesce(s.second_after_min, 60) AS second_m,
      coalesce(s.still_after_min, 15) AS still_m, coalesce(s.repeat_min, 60) AS repeat_m
    FROM public.employees e
    LEFT JOIN public.clock_reminder_settings s ON s.company_id = e.company_id
    WHERE e.is_active AND e.shift_template_id IS NOT NULL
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

    IF v_first_in IS NULL THEN
      IF v_last.type = 'in' THEN CONTINUE; END IF;   -- still in from yesterday: the midnight close handles it
      IF v_now >= h.start_min + r.second_m THEN v_kind := 'not_in_2';
      ELSIF v_now >= h.start_min + r.first_m THEN v_kind := 'not_in_1';
      END IF;
      v_title := 'You haven''t clocked in';
      v_body := 'Your shift started at ' || to_char(make_time(h.start_min / 60 % 24, h.start_min % 60, 0), 'HH24:MI') || '. Tap to clock in.';
      v_url := '/dashboard/employee/overview';
      -- don't send the first one if it's already time for the second
      IF v_kind = 'not_in_2' AND NOT EXISTS (SELECT 1 FROM public.clock_reminders_sent x WHERE x.employee_id = r.emp AND x.day = v_day AND x.kind = 'not_in_1') THEN
        v_kind := 'not_in_1';
      END IF;
    ELSIF v_last.type = 'in' THEN
      CONTINUE WHEN EXISTS (SELECT 1 FROM public.clock_still_working w WHERE w.employee_id = r.emp AND w.day = v_day);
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

CREATE OR REPLACE FUNCTION public.hr_reminder_status(p_company_id uuid)
RETURNS TABLE (employee_id uuid, phones int, reminded text[], still_working boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
#variable_conflict use_column
DECLARE v_day date := (now() AT TIME ZONE public._company_tz(p_company_id))::date;
BEGIN
  IF auth.uid() IS NULL OR NOT (p_company_id = ANY (public.user_company_ids()))
     OR NOT public.role_is_hr_or_above(public.get_my_role(p_company_id)) THEN
    RAISE EXCEPTION 'NOT_ALLOWED';
  END IF;
  RETURN QUERY
  SELECT e.id,
    (SELECT count(*)::int FROM public.push_subscriptions s WHERE s.employee_id = e.id),
    (SELECT array_agg(r.kind || '@' || to_char(r.sent_at AT TIME ZONE public._company_tz(p_company_id), 'HH24:MI') || '@' || coalesce(r.delivered, 0) ORDER BY r.sent_at)
       FROM public.clock_reminders_sent r WHERE r.employee_id = e.id AND r.day = v_day),
    EXISTS (SELECT 1 FROM public.clock_still_working w WHERE w.employee_id = e.id AND w.day = v_day)
  FROM public.employees e WHERE e.company_id = p_company_id AND e.is_active;
END $function$;
ALTER TABLE public.clock_still_working DROP COLUMN IF EXISTS until;
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261202170000';
COMMIT;
