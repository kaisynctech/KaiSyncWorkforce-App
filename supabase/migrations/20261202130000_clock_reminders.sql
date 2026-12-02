-- Clock reminders (2 Dec 2026)
--  • Phone reminders (web push) from each person's own shift:
--      not clocked in: start + 15 min, and start + 60 min
--      still clocked in: expected finish + 15 min, then every hour (expected finish = later of shift end and
--      first clock-in + shift length, so someone who came in late isn't reminded while making up time)
--    Nobody on approved leave, marked off, or on a day their shift doesn't include. "Still working" stops the
--    reminders for that day.
--  • A shift still open at midnight is closed with no hours ("Closed at midnight") and waits for the real time:
--    the person gives it the next time they open the app, HR approves it, and only then do the hours count.
--  • The private key for reminders is made by the sender itself and kept in a table nobody can read.

-- ── Settings (one row per company; no row = the defaults) ──
CREATE TABLE IF NOT EXISTS public.clock_reminder_settings (
  company_id uuid PRIMARY KEY REFERENCES public.companies(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT true,
  first_after_min int NOT NULL DEFAULT 15 CHECK (first_after_min BETWEEN 0 AND 240),
  second_after_min int NOT NULL DEFAULT 60 CHECK (second_after_min BETWEEN 0 AND 480),
  still_after_min int NOT NULL DEFAULT 15 CHECK (still_after_min BETWEEN 0 AND 240),
  repeat_min int NOT NULL DEFAULT 60 CHECK (repeat_min BETWEEN 15 AND 480),
  close_at_midnight boolean NOT NULL DEFAULT true,   -- only companies with a settings row are closed at midnight
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.clock_reminder_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS clock_reminder_settings_read ON public.clock_reminder_settings;
CREATE POLICY clock_reminder_settings_read ON public.clock_reminder_settings FOR SELECT TO authenticated
  USING (company_id = ANY (public.user_company_ids()));
GRANT SELECT ON public.clock_reminder_settings TO authenticated;

-- ── Phones that allowed reminders ──
CREATE TABLE IF NOT EXISTS public.push_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  endpoint text NOT NULL UNIQUE,
  p256dh text NOT NULL,
  auth text NOT NULL,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  last_sent_at timestamptz
);
CREATE INDEX IF NOT EXISTS push_subscriptions_employee ON public.push_subscriptions (employee_id);
ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;
-- No direct access: HR sees "on/off" through hr_reminder_status; phones save through employee_save_push.

-- ── What was sent (one row per person, day and reminder) ──
CREATE TABLE IF NOT EXISTS public.clock_reminders_sent (
  id bigserial PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  day date NOT NULL,
  kind text NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  phones int NOT NULL DEFAULT 0,
  delivered int,
  UNIQUE (employee_id, day, kind)
);
ALTER TABLE public.clock_reminders_sent ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS clock_reminders_sent_read ON public.clock_reminders_sent;
CREATE POLICY clock_reminders_sent_read ON public.clock_reminders_sent FOR SELECT TO authenticated
  USING (company_id = ANY (public.user_company_ids()));
GRANT SELECT ON public.clock_reminders_sent TO authenticated;

-- ── "Still working" (no more reminders that day) ──
CREATE TABLE IF NOT EXISTS public.clock_still_working (
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  day date NOT NULL,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  set_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (employee_id, day)
);
ALTER TABLE public.clock_still_working ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS clock_still_working_read ON public.clock_still_working;
CREATE POLICY clock_still_working_read ON public.clock_still_working FOR SELECT TO authenticated
  USING (company_id = ANY (public.user_company_ids()));
GRANT SELECT ON public.clock_still_working TO authenticated;

-- ── Shifts waiting for a real finish time ──
CREATE TABLE IF NOT EXISTS public.attendance_approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  day date NOT NULL,
  kind text NOT NULL DEFAULT 'closed_midnight' CHECK (kind IN ('closed_midnight')),
  in_punch_id uuid NOT NULL,
  out_punch_id uuid NOT NULL,
  worker_time time,
  worker_reason text,
  worker_answered_at timestamptz,
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'approved')),
  approved_time time,
  decided_by uuid,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (out_punch_id)
);
CREATE INDEX IF NOT EXISTS attendance_approvals_waiting ON public.attendance_approvals (company_id) WHERE status = 'waiting';
ALTER TABLE public.attendance_approvals ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS attendance_approvals_read ON public.attendance_approvals;
CREATE POLICY attendance_approvals_read ON public.attendance_approvals FOR SELECT TO authenticated
  USING (company_id = ANY (public.user_company_ids()));
GRANT SELECT ON public.attendance_approvals TO authenticated;

-- ── Reminder keys (made by the sender; nobody else can read the table) ──
CREATE TABLE IF NOT EXISTS public.push_vapid (
  id int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  public_key text NOT NULL,
  private_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.push_vapid ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.push_vapid FROM anon, authenticated;

-- ── Helpers ──
CREATE OR REPLACE FUNCTION public._company_tz(p_company_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
  SELECT coalesce((SELECT nullif(trim(timezone), '') FROM public.company_settings WHERE company_id = p_company_id LIMIT 1), 'Africa/Johannesburg')
$function$;

-- The hours a shift asks for on a date (minutes since midnight; finish can pass midnight), or nothing on a day off.
CREATE OR REPLACE FUNCTION public._shift_hours_on(p_template_id uuid, p_day date, OUT start_min int, OUT end_min int)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE t public.employee_shift_templates%ROWTYPE; wd int := extract(dow FROM p_day); a time; b time;
BEGIN
  SELECT * INTO t FROM public.employee_shift_templates WHERE id = p_template_id;
  IF NOT FOUND THEN RETURN; END IF;
  IF wd = 6 THEN
    IF NOT t.works_saturday THEN RETURN; END IF;
    a := coalesce(t.weekend_start_time, t.start_time); b := coalesce(t.weekend_end_time, t.end_time);
  ELSIF wd = 0 THEN
    IF NOT t.works_sunday THEN RETURN; END IF;
    a := coalesce(t.sunday_start_time, t.start_time); b := coalesce(t.sunday_end_time, t.end_time);
  ELSE
    a := t.start_time; b := t.end_time;
  END IF;
  IF a IS NULL OR b IS NULL THEN RETURN; END IF;
  start_min := extract(hour FROM a)::int * 60 + extract(minute FROM a)::int;
  end_min := extract(hour FROM b)::int * 60 + extract(minute FROM b)::int;
  IF end_min <= start_min THEN end_min := end_min + 1440; END IF;
END $function$;

-- ── Phone side (worker sign-in or session code) ──
CREATE OR REPLACE FUNCTION public.push_public_key()
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
  SELECT public_key FROM public.push_vapid WHERE id = 1
$function$;

CREATE OR REPLACE FUNCTION public.employee_save_push(p_company_id uuid, p_employee_id uuid, p_session_token text,
  p_endpoint text, p_p256dh text, p_auth text, p_user_agent text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
BEGIN
  PERFORM public._assert_worker_access(p_company_id, p_employee_id, p_session_token);
  IF coalesce(p_endpoint, '') !~ '^https://' OR coalesce(p_p256dh, '') = '' OR coalesce(p_auth, '') = '' THEN
    RAISE EXCEPTION 'BAD_SUBSCRIPTION';
  END IF;
  INSERT INTO public.push_subscriptions (company_id, employee_id, endpoint, p256dh, auth, user_agent)
  VALUES (p_company_id, p_employee_id, p_endpoint, p_p256dh, p_auth, left(p_user_agent, 300))
  ON CONFLICT (endpoint) DO UPDATE SET company_id = EXCLUDED.company_id, employee_id = EXCLUDED.employee_id,
    p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, user_agent = EXCLUDED.user_agent, last_seen_at = now();
END $function$;

CREATE OR REPLACE FUNCTION public.employee_push_status(p_company_id uuid, p_employee_id uuid, p_session_token text, p_endpoint text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
BEGIN
  PERFORM public._assert_worker_access(p_company_id, p_employee_id, p_session_token);
  RETURN EXISTS (SELECT 1 FROM public.push_subscriptions WHERE employee_id = p_employee_id AND endpoint = p_endpoint);
END $function$;

CREATE OR REPLACE FUNCTION public.employee_still_working(p_company_id uuid, p_employee_id uuid, p_session_token text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
BEGIN
  PERFORM public._assert_worker_access(p_company_id, p_employee_id, p_session_token);
  INSERT INTO public.clock_still_working (employee_id, day, company_id)
  VALUES (p_employee_id, (now() AT TIME ZONE public._company_tz(p_company_id))::date, p_company_id)
  ON CONFLICT (employee_id, day) DO UPDATE SET set_at = now();
END $function$;

-- The oldest shift closed at midnight that this person hasn't given a finish time for yet.
CREATE OR REPLACE FUNCTION public.employee_finish_question(p_company_id uuid, p_employee_id uuid, p_session_token text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE a public.attendance_approvals%ROWTYPE; v_in timestamptz; v_tz text := public._company_tz(p_company_id);
BEGIN
  PERFORM public._assert_worker_access(p_company_id, p_employee_id, p_session_token);
  SELECT * INTO a FROM public.attendance_approvals
   WHERE employee_id = p_employee_id AND company_id = p_company_id AND status = 'waiting' AND worker_time IS NULL
   ORDER BY day LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT date_time INTO v_in FROM public.time_punches WHERE id = a.in_punch_id;
  RETURN jsonb_build_object('id', a.id, 'day', a.day, 'clock_in', to_char(v_in AT TIME ZONE v_tz, 'HH24:MI'));
END $function$;

CREATE OR REPLACE FUNCTION public.employee_give_finish_time(p_company_id uuid, p_employee_id uuid, p_session_token text,
  p_approval_id uuid, p_time text, p_reason text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE a public.attendance_approvals%ROWTYPE; v_t time; v_in timestamptz; v_tz text := public._company_tz(p_company_id);
BEGIN
  PERFORM public._assert_worker_access(p_company_id, p_employee_id, p_session_token);
  SELECT * INTO a FROM public.attendance_approvals WHERE id = p_approval_id AND employee_id = p_employee_id AND company_id = p_company_id FOR UPDATE;
  IF NOT FOUND OR a.status <> 'waiting' THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  v_t := nullif(trim(coalesce(p_time, '')), '')::time;
  IF v_t IS NULL THEN RAISE EXCEPTION 'Please give the time you left.'; END IF;
  SELECT date_time INTO v_in FROM public.time_punches WHERE id = a.in_punch_id;
  IF (a.day + v_t) <= (v_in AT TIME ZONE v_tz) THEN RAISE EXCEPTION 'That is before you clocked in. Please check the time.'; END IF;
  UPDATE public.attendance_approvals SET worker_time = v_t, worker_reason = nullif(trim(coalesce(p_reason, '')), ''),
    worker_answered_at = now() WHERE id = a.id;
END $function$;

-- ── HR side ──
CREATE OR REPLACE FUNCTION public.hr_approve_finish_time(p_approval_id uuid, p_time text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE a public.attendance_approvals%ROWTYPE; v_t time; v_in timestamptz; v_tz text; v_out timestamptz;
BEGIN
  SELECT * INTO a FROM public.attendance_approvals WHERE id = p_approval_id FOR UPDATE;
  IF NOT FOUND OR auth.uid() IS NULL OR NOT (a.company_id = ANY (public.user_company_ids()))
     OR NOT public.role_is_hr_or_above(public.get_my_role(a.company_id)) THEN
    RAISE EXCEPTION 'NOT_ALLOWED';
  END IF;
  IF a.status <> 'waiting' THEN RAISE EXCEPTION 'Already approved.'; END IF;
  v_tz := public._company_tz(a.company_id);
  v_t := coalesce(nullif(trim(coalesce(p_time, '')), '')::time, a.worker_time);
  IF v_t IS NULL THEN RAISE EXCEPTION 'Please set the time they left.'; END IF;
  SELECT date_time INTO v_in FROM public.time_punches WHERE id = a.in_punch_id;
  v_out := (a.day + v_t) AT TIME ZONE v_tz;
  IF v_out <= v_in THEN RAISE EXCEPTION 'The finish time is before they clocked in.'; END IF;
  UPDATE public.time_punches SET date_time = v_out,
    notes = 'Forgot to clock out · time ' || CASE WHEN a.worker_time = v_t THEN 'given by worker' ELSE 'set by HR' END || ', approved'
   WHERE id = a.out_punch_id;
  UPDATE public.attendance_approvals SET status = 'approved', approved_time = v_t, decided_by = auth.uid(), decided_at = now() WHERE id = a.id;
  BEGIN
    PERFORM write_audit_event(a.company_id, 'attendance.finish_time_approved', 'employee', a.employee_id::text,
      jsonb_build_object('day', a.day, 'worker_time', a.worker_time), jsonb_build_object('approved_time', v_t));
  EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'audit_write_failed: % %', SQLSTATE, SQLERRM;
  END;
END $function$;

-- Reminder status for HR: who has a phone set up, and today's reminders.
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

CREATE OR REPLACE FUNCTION public.hr_save_reminder_settings(p_company_id uuid, p_enabled boolean, p_first int, p_second int,
  p_still int, p_repeat int, p_close_at_midnight boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
BEGIN
  IF auth.uid() IS NULL OR NOT (p_company_id = ANY (public.user_company_ids()))
     OR NOT public.role_is_hr_or_above(public.get_my_role(p_company_id)) THEN
    RAISE EXCEPTION 'NOT_ALLOWED';
  END IF;
  INSERT INTO public.clock_reminder_settings (company_id, enabled, first_after_min, second_after_min, still_after_min, repeat_min, close_at_midnight, updated_at)
  VALUES (p_company_id, p_enabled, p_first, p_second, p_still, p_repeat, p_close_at_midnight, now())
  ON CONFLICT (company_id) DO UPDATE SET enabled = EXCLUDED.enabled, first_after_min = EXCLUDED.first_after_min,
    second_after_min = EXCLUDED.second_after_min, still_after_min = EXCLUDED.still_after_min, repeat_min = EXCLUDED.repeat_min,
    close_at_midnight = EXCLUDED.close_at_midnight, updated_at = now();
END $function$;

-- On for Ironvale (test company) only. Every other company (Winters included) switches it on in
-- Attendance → Needs attention → Clock reminders, once the new screens are live.
INSERT INTO public.clock_reminder_settings (company_id) VALUES ('ac99a73d-3768-4191-b8c3-550802d1ae26')
ON CONFLICT (company_id) DO NOTHING;

-- ── Close shifts still open after midnight (runs every hour; each company in its own time zone) ──
CREATE OR REPLACE FUNCTION public.clock_close_forgotten_shifts()
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE r record; v_out uuid; v_n int := 0;
BEGIN
  FOR r IN
    WITH last AS (
      SELECT DISTINCT ON (p.employee_id) p.id, p.company_id, p.employee_id, p.type, p.date_time
        FROM public.time_punches p
       WHERE p.date_time > now() - interval '3 days'
       ORDER BY p.employee_id, p.date_time DESC, p.created_at DESC
    )
    SELECT l.*, public._company_tz(l.company_id) AS tz FROM last l
    JOIN public.clock_reminder_settings s ON s.company_id = l.company_id
     WHERE l.type = 'in' AND s.close_at_midnight
  LOOP
    CONTINUE WHEN (r.date_time AT TIME ZONE r.tz)::date >= (now() AT TIME ZONE r.tz)::date;
    -- Closed with no hours (out = in) until the real time is given and approved.
    INSERT INTO public.time_punches (company_id, employee_id, type, date_time, notes)
    VALUES (r.company_id, r.employee_id, 'out', r.date_time, 'Closed at midnight · waiting for the real finish time')
    RETURNING id INTO v_out;
    INSERT INTO public.attendance_approvals (company_id, employee_id, day, in_punch_id, out_punch_id)
    VALUES (r.company_id, r.employee_id, (r.date_time AT TIME ZONE r.tz)::date, r.id, v_out);
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END $function$;

-- ── Which reminders are due now. Logs them (so each goes once) and returns the phones to send to. ──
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

CREATE OR REPLACE FUNCTION public.clock_reminder_result(p_log_id bigint, p_delivered int, p_gone text[])
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
BEGIN
  UPDATE public.clock_reminders_sent SET delivered = p_delivered WHERE id = p_log_id;
  IF p_gone IS NOT NULL AND array_length(p_gone, 1) > 0 THEN
    DELETE FROM public.push_subscriptions WHERE endpoint = ANY (p_gone);
  END IF;
  UPDATE public.push_subscriptions SET last_sent_at = now()
   WHERE employee_id = (SELECT employee_id FROM public.clock_reminders_sent WHERE id = p_log_id);
END $function$;

-- Only the sender (service role) can use these.
REVOKE ALL ON FUNCTION public.clock_reminders_due(), public.clock_reminder_result(bigint, int, text[]),
  public.clock_close_forgotten_shifts(), public._shift_hours_on(uuid, date), public._company_tz(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.clock_reminders_due(), public.clock_reminder_result(bigint, int, text[]) TO service_role;

REVOKE ALL ON FUNCTION public.employee_save_push(uuid, uuid, text, text, text, text, text), public.employee_push_status(uuid, uuid, text, text),
  public.employee_still_working(uuid, uuid, text), public.employee_finish_question(uuid, uuid, text),
  public.employee_give_finish_time(uuid, uuid, text, uuid, text, text), public.hr_approve_finish_time(uuid, text),
  public.hr_reminder_status(uuid), public.hr_save_reminder_settings(uuid, boolean, int, int, int, int, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.push_public_key() TO anon, authenticated;
-- Worker screens use a session code without a sign-in, like the clock itself.
GRANT EXECUTE ON FUNCTION public.employee_save_push(uuid, uuid, text, text, text, text, text), public.employee_push_status(uuid, uuid, text, text),
  public.employee_still_working(uuid, uuid, text), public.employee_finish_question(uuid, uuid, text),
  public.employee_give_finish_time(uuid, uuid, text, uuid, text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hr_approve_finish_time(uuid, text), public.hr_reminder_status(uuid),
  public.hr_save_reminder_settings(uuid, boolean, int, int, int, int, boolean) TO authenticated;

-- ── Schedules ──
-- A key only the database and the sender know (made here, never shown).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'clock_reminders_secret') THEN
    PERFORM vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'clock_reminders_secret', 'Header the clock reminder sender checks');
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.clock_reminders_secret_ok(p_secret text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
  SELECT p_secret IS NOT NULL AND p_secret = (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'clock_reminders_secret' LIMIT 1)
$function$;
REVOKE ALL ON FUNCTION public.clock_reminders_secret_ok(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.clock_reminders_secret_ok(text) TO service_role;

CREATE OR REPLACE FUNCTION public.clock_reminders_kick()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE v_secret text;
BEGIN
  -- Nothing to send, and the keys already exist (the first run makes them so phones can sign up).
  IF NOT EXISTS (SELECT 1 FROM public.push_subscriptions) AND EXISTS (SELECT 1 FROM public.push_vapid) THEN RETURN; END IF;
  SELECT decrypted_secret INTO v_secret FROM vault.decrypted_secrets WHERE name = 'clock_reminders_secret' LIMIT 1;
  IF v_secret IS NULL THEN RETURN; END IF;
  PERFORM net.http_post(
    url := 'https://vcivtjwreybaxgtdhtou.supabase.co/functions/v1/clock_reminders',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-reminder-secret', v_secret),
    body := '{}'::jsonb, timeout_milliseconds := 30000);
END $function$;
REVOKE ALL ON FUNCTION public.clock_reminders_kick() FROM PUBLIC, anon, authenticated;

SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname IN ('clock-reminders', 'clock-close-forgotten');
SELECT cron.schedule('clock-reminders', '*/5 * * * *', 'SELECT public.clock_reminders_kick()');
SELECT cron.schedule('clock-close-forgotten', '7 * * * *', 'SELECT public.clock_close_forgotten_shifts()');
