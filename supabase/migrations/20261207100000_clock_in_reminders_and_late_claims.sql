-- Clock-in reminders before and at the start, and "I was here earlier" (7 Dec 2026, Nyarie)
--  • Two new reminders for people who haven't clocked in yet: 5 minutes before their shift starts, and at the start.
--    The existing ones (start + 15 and start + 60) stay. All of them stop once the person clocks in.
--  • Someone who clocks in 15+ minutes late is asked "Were you here earlier?". If they say yes they give the time
--    they arrived (today only, never before their shift start) and a reason. Their clock-in stays at the real tap
--    time until HR approves; HR sees the evidence (reminders that reached the phone, when the app was first
--    opened, where they clocked in, how many claims this month). Approve moves the clock-in; Decline keeps it.
-- Undo: supabase/maintenance/undo_20261207100000_clock_in_reminders_and_late_claims.sql

-- ── Settings: the two new reminders (on by default) ──
ALTER TABLE public.clock_reminder_settings
  ADD COLUMN IF NOT EXISTS before_start_min int NOT NULL DEFAULT 5 CHECK (before_start_min BETWEEN 0 AND 60),
  ADD COLUMN IF NOT EXISTS at_start boolean NOT NULL DEFAULT true;

-- ── Who gets which reminder now ──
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

-- ── "I was here earlier" ──
CREATE TABLE IF NOT EXISTS public.late_in_claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  day date NOT NULL,
  in_punch_id uuid NOT NULL UNIQUE,
  tapped_at timestamptz NOT NULL,                 -- when they actually clocked in
  shift_start time,
  claimed_time time,                              -- null when they said they arrived when they clocked in
  reason text,
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'approved', 'declined', 'not_claimed')),
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,    -- reminders that reached the phone, first time the app was opened, where, claims this month
  decided_by uuid,
  decided_at timestamptz,
  hr_note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS late_in_claims_company_day ON public.late_in_claims (company_id, day);
ALTER TABLE public.late_in_claims ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS late_in_claims_hr_read ON public.late_in_claims;
CREATE POLICY late_in_claims_hr_read ON public.late_in_claims FOR SELECT TO authenticated
  USING (company_id = ANY (public.user_company_ids()) AND public.role_is_hr_or_above(public.get_my_role(company_id)));
GRANT SELECT ON public.late_in_claims TO authenticated;

-- Today's clock-in, if it was 15+ minutes late and they haven't answered yet.
CREATE OR REPLACE FUNCTION public.employee_late_in_question(p_company_id uuid, p_employee_id uuid, p_session_token text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE v_tz text := public._company_tz(p_company_id); v_day date; v_tpl uuid; h record; p record; v_in int;
BEGIN
  PERFORM public._assert_worker_access(p_company_id, p_employee_id, p_session_token);
  v_day := (now() AT TIME ZONE v_tz)::date;
  SELECT shift_template_id INTO v_tpl FROM public.employees WHERE id = p_employee_id AND company_id = p_company_id;
  IF v_tpl IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO h FROM public._shift_hours_on(v_tpl, v_day);
  IF h.start_min IS NULL THEN RETURN NULL; END IF;
  SELECT tp.id, tp.date_time INTO p FROM public.time_punches tp
   WHERE tp.employee_id = p_employee_id AND tp.company_id = p_company_id AND tp.type = 'in'
     AND (tp.date_time AT TIME ZONE v_tz)::date = v_day
   ORDER BY tp.date_time LIMIT 1;
  IF p.id IS NULL THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM public.late_in_claims c WHERE c.in_punch_id = p.id) THEN RETURN NULL; END IF;
  v_in := extract(hour FROM p.date_time AT TIME ZONE v_tz)::int * 60 + extract(minute FROM p.date_time AT TIME ZONE v_tz)::int;
  IF v_in < h.start_min + 15 THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('punch_id', p.id, 'day', v_day,
    'clock_in', to_char(p.date_time AT TIME ZONE v_tz, 'HH24:MI'),
    'shift_start', to_char(make_time(h.start_min / 60 % 24, h.start_min % 60, 0), 'HH24:MI'),
    'late_min', v_in - h.start_min);
END $function$;

-- The worker's answer. p_claimed = false: "I arrived when I clocked in" (nothing changes, not asked again).
CREATE OR REPLACE FUNCTION public.employee_answer_late_in(p_company_id uuid, p_employee_id uuid, p_session_token text,
  p_punch_id uuid, p_claimed boolean, p_time text DEFAULT NULL, p_reason text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE v_tz text := public._company_tz(p_company_id); v_day date; v_tpl uuid; h record; p record;
  v_t time; v_start time; v_reason text; v_ev jsonb; v_id uuid; v_month int;
BEGIN
  PERFORM public._assert_worker_access(p_company_id, p_employee_id, p_session_token);
  v_day := (now() AT TIME ZONE v_tz)::date;
  SELECT tp.id, tp.date_time, tp.address, tp.latitude, tp.longitude INTO p FROM public.time_punches tp
   WHERE tp.id = p_punch_id AND tp.employee_id = p_employee_id AND tp.company_id = p_company_id AND tp.type = 'in';
  IF p.id IS NULL THEN RAISE EXCEPTION 'We couldn''t find that clock-in.'; END IF;
  IF (p.date_time AT TIME ZONE v_tz)::date <> v_day THEN RAISE EXCEPTION 'You can only do this on the same day.'; END IF;
  IF EXISTS (SELECT 1 FROM public.late_in_claims c WHERE c.in_punch_id = p.id) THEN RAISE EXCEPTION 'You already answered this.'; END IF;
  SELECT shift_template_id INTO v_tpl FROM public.employees WHERE id = p_employee_id;
  SELECT * INTO h FROM public._shift_hours_on(v_tpl, v_day);
  v_start := CASE WHEN h.start_min IS NULL THEN NULL ELSE make_time(h.start_min / 60 % 24, h.start_min % 60, 0) END;

  IF NOT coalesce(p_claimed, false) THEN
    INSERT INTO public.late_in_claims (company_id, employee_id, day, in_punch_id, tapped_at, shift_start, status)
    VALUES (p_company_id, p_employee_id, v_day, p.id, p.date_time, v_start, 'not_claimed') RETURNING id INTO v_id;
    RETURN jsonb_build_object('id', v_id, 'status', 'not_claimed');
  END IF;

  IF v_start IS NULL THEN RAISE EXCEPTION 'You have no shift today, so please ask HR to fix the time.'; END IF;
  v_t := nullif(trim(coalesce(p_time, '')), '')::time;
  IF v_t IS NULL THEN RAISE EXCEPTION 'Please give the time you arrived.'; END IF;
  v_reason := nullif(trim(coalesce(p_reason, '')), '');
  IF v_reason IS NULL THEN RAISE EXCEPTION 'Please say why you didn''t clock in when you arrived.'; END IF;
  IF v_t < v_start THEN RAISE EXCEPTION 'You can''t pick a time before your shift started (%).', to_char(v_start, 'HH24:MI'); END IF;
  IF (v_day + v_t) >= (p.date_time AT TIME ZONE v_tz) THEN RAISE EXCEPTION 'That isn''t earlier than when you clocked in (%).', to_char(p.date_time AT TIME ZONE v_tz, 'HH24:MI'); END IF;

  SELECT count(*)::int + 1 INTO v_month FROM public.late_in_claims c
   WHERE c.employee_id = p_employee_id AND c.status <> 'not_claimed' AND date_trunc('month', c.day) = date_trunc('month', v_day);
  v_ev := jsonb_build_object(
    'reminders', coalesce((SELECT jsonb_agg(jsonb_build_object('kind', s.kind, 'at', to_char(s.sent_at AT TIME ZONE v_tz, 'HH24:MI'),
                    'delivered', coalesce(s.delivered, 0)) ORDER BY s.sent_at)
                   FROM public.clock_reminders_sent s
                  WHERE s.employee_id = p_employee_id AND s.day = v_day AND s.sent_at <= p.date_time
                    AND (s.kind IN ('soon_in', 'start_in') OR s.kind LIKE 'not_in%')), '[]'::jsonb),
    'first_opened', (SELECT to_char(min(a.created_at) AT TIME ZONE v_tz, 'HH24:MI') FROM public.app_events a
                      WHERE a.company_id = p_company_id AND a.action = 'opened' AND a.meta->>'employee_id' = p_employee_id::text
                        AND (a.created_at AT TIME ZONE v_tz)::date = v_day AND a.created_at <= p.date_time),
    'address', p.address,
    'has_location', p.latitude IS NOT NULL,
    'month_count', v_month);
  INSERT INTO public.late_in_claims (company_id, employee_id, day, in_punch_id, tapped_at, shift_start, claimed_time, reason, evidence)
  VALUES (p_company_id, p_employee_id, v_day, p.id, p.date_time, v_start, v_t, v_reason, v_ev) RETURNING id INTO v_id;
  RETURN jsonb_build_object('id', v_id, 'status', 'waiting');
END $function$;

-- HR: approve (the clock-in moves to the time they gave) or decline (it stays at the tap time).
CREATE OR REPLACE FUNCTION public.hr_decide_late_in(p_claim_id uuid, p_approve boolean, p_note text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE c public.late_in_claims%ROWTYPE; v_tz text;
BEGIN
  SELECT * INTO c FROM public.late_in_claims WHERE id = p_claim_id FOR UPDATE;
  IF NOT FOUND OR auth.uid() IS NULL OR NOT (c.company_id = ANY (public.user_company_ids()))
     OR NOT public.role_is_hr_or_above(public.get_my_role(c.company_id)) THEN
    RAISE EXCEPTION 'NOT_ALLOWED';
  END IF;
  IF c.status <> 'waiting' THEN RAISE EXCEPTION 'This was already decided.'; END IF;
  v_tz := public._company_tz(c.company_id);
  IF coalesce(p_approve, false) THEN
    UPDATE public.time_punches
       SET date_time = (c.day + c.claimed_time) AT TIME ZONE v_tz,
           notes = concat_ws(' · ', nullif(notes, ''), 'Arrived ' || to_char(c.claimed_time, 'HH24:MI') || ' (given by worker, approved by HR; tapped '
                   || to_char(c.tapped_at AT TIME ZONE v_tz, 'HH24:MI') || ')')
     WHERE id = c.in_punch_id;
  END IF;
  UPDATE public.late_in_claims SET status = CASE WHEN coalesce(p_approve, false) THEN 'approved' ELSE 'declined' END,
    decided_by = auth.uid(), decided_at = now(), hr_note = nullif(trim(coalesce(p_note, '')), '')
   WHERE id = c.id;
  BEGIN
    PERFORM write_audit_event(c.company_id, CASE WHEN coalesce(p_approve, false) THEN 'attendance.late_in_approved' ELSE 'attendance.late_in_declined' END,
      'employee', c.employee_id::text,
      jsonb_build_object('day', c.day, 'tapped_at', c.tapped_at, 'claimed_time', c.claimed_time, 'reason', c.reason),
      jsonb_build_object('approved', coalesce(p_approve, false)));
  EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'audit_write_failed: % %', SQLSTATE, SQLERRM;
  END;
END $function$;

REVOKE ALL ON FUNCTION public.employee_late_in_question(uuid, uuid, text), public.employee_answer_late_in(uuid, uuid, text, uuid, boolean, text, text),
  public.hr_decide_late_in(uuid, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.employee_late_in_question(uuid, uuid, text), public.employee_answer_late_in(uuid, uuid, text, uuid, boolean, text, text)
  TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hr_decide_late_in(uuid, boolean, text) TO authenticated;
