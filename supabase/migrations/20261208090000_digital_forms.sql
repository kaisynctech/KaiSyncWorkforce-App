-- Digital forms: Daily PPE check (after clock-in, supervisor verifies) and Toolbox talk register
-- (attendees sign, Managing Director signs off). Builds on workflow_form_templates / workflow_form_submissions.
-- Undo: supabase/maintenance/undo_20261208090000_digital_forms.sql

-- ── Columns ──────────────────────────────────────────────────────────────────
ALTER TABLE public.workflow_form_templates
  ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'form',
  ADD COLUMN IF NOT EXISTS config jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.workflow_form_templates
  ADD CONSTRAINT workflow_form_templates_kind_chk CHECK (kind IN ('form', 'daily_check', 'register'));

ALTER TABLE public.workflow_form_submissions
  ADD COLUMN IF NOT EXISTS form_date date,
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'submitted',
  ADD COLUMN IF NOT EXISTS failed_items text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS verification jsonb,
  ADD COLUMN IF NOT EXISTS verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS verified_by_employee uuid REFERENCES public.employees(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS verified_by_user uuid,
  ADD COLUMN IF NOT EXISTS signoff jsonb,
  ADD COLUMN IF NOT EXISTS signed_off_at timestamptz,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE public.workflow_form_submissions
  ADD CONSTRAINT workflow_form_submissions_status_chk
  CHECK (status IN ('submitted', 'to_verify', 'cleared', 'not_cleared', 'open', 'to_sign', 'signed'));

CREATE INDEX IF NOT EXISTS workflow_form_submissions_day_idx
  ON public.workflow_form_submissions (company_id, template_id, form_date);
-- One PPE check per person per day (daily checks are the only forms using these statuses).
CREATE UNIQUE INDEX IF NOT EXISTS workflow_form_submissions_one_check_a_day
  ON public.workflow_form_submissions (template_id, submitted_by, form_date)
  WHERE status IN ('to_verify', 'cleared', 'not_cleared');

CREATE TABLE IF NOT EXISTS public.workflow_form_reminders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  template_id uuid NOT NULL REFERENCES public.workflow_form_templates(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  day date NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  sent_by uuid,
  UNIQUE (template_id, employee_id, day)
);
ALTER TABLE public.workflow_form_reminders ENABLE ROW LEVEL SECURITY;

-- ── Who is "office" (owner / admin / HR / manager) for a company ─────────────
CREATE OR REPLACE FUNCTION public._office_company_ids()
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT company_id FROM public.company_relationships
  WHERE user_id = auth.uid() AND is_active = true
    AND role IN ('owner', 'admin', 'hr', 'hr_admin', 'manager')
$$;

-- ── Access rules: workers only go through the functions below; office reads and manages ──
DROP POLICY IF EXISTS workflow_form_submissions_all ON public.workflow_form_submissions;
CREATE POLICY workflow_form_submissions_office ON public.workflow_form_submissions
  FOR ALL TO authenticated
  USING (company_id IN (SELECT public._office_company_ids()))
  WITH CHECK (company_id IN (SELECT public._office_company_ids()));

DROP POLICY IF EXISTS workflow_form_templates_all ON public.workflow_form_templates;
CREATE POLICY workflow_form_templates_read ON public.workflow_form_templates
  FOR SELECT TO authenticated
  USING (company_id IN (SELECT unnest(public.user_company_ids())));
CREATE POLICY workflow_form_templates_office ON public.workflow_form_templates
  FOR ALL TO authenticated
  USING (company_id IN (SELECT public._office_company_ids()))
  WITH CHECK (company_id IN (SELECT public._office_company_ids()));

CREATE POLICY workflow_form_reminders_office ON public.workflow_form_reminders
  FOR SELECT TO authenticated
  USING (company_id IN (SELECT public._office_company_ids()));

-- ── Helpers (not callable from the app) ──────────────────────────────────────
CREATE OR REPLACE FUNCTION public._form_today(p_company_id uuid)
RETURNS date LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT (now() AT TIME ZONE public._company_tz(p_company_id))::date
$$;

CREATE OR REPLACE FUNCTION public._form_prefill(p_company_id uuid, p_employee_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT jsonb_build_object(
    'employee_id', e.id,
    'name', trim(concat_ws(' ', e.name, e.surname)),
    'number', coalesce(nullif(trim(e.employee_number), ''), nullif(trim(e.employee_code), '')),
    'site', coalesce(b.name, nullif(trim(e.branch), '')),
    'site_id', e.branch_id,
    'job_title', nullif(trim(e.position), ''),
    'supervisor', nullif(trim(concat_ws(' ', m.name, m.surname)), ''),
    'supervisor_id', m.id)
  FROM public.employees e
  LEFT JOIN public.branches b ON b.id = e.branch_id
  LEFT JOIN public.employees m ON m.id = e.manager_id
  WHERE e.id = p_employee_id AND e.company_id = p_company_id
$$;

CREATE OR REPLACE FUNCTION public._form_first_in(p_company_id uuid, p_employee_id uuid, p_day date)
RETURNS timestamptz LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT min(p.date_time) FROM public.time_punches p
  WHERE p.company_id = p_company_id AND p.employee_id = p_employee_id AND p.type = 'in'
    AND p.date_time >= (p_day::timestamp AT TIME ZONE public._company_tz(p_company_id))
    AND p.date_time <  ((p_day + 1)::timestamp AT TIME ZONE public._company_tz(p_company_id))
$$;

CREATE OR REPLACE FUNCTION public._form_signature_ok(p_sig text)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT p_sig IS NOT NULL AND p_sig LIKE 'data:image/png;base64,%' AND length(p_sig) BETWEEN 200 AND 400000
$$;

-- Checks the answers against the template and returns the short names of failed items.
CREATE OR REPLACE FUNCTION public._daily_check_failed(p_config jsonb, p_answers jsonb)
RETURNS text[] LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE sec jsonb; it jsonb; v_ans text; v_fail text; v_out text[] := '{}';
BEGIN
  FOR sec IN SELECT * FROM jsonb_array_elements(coalesce(p_config->'sections', '[]'::jsonb)) LOOP
    FOR it IN SELECT * FROM jsonb_array_elements(coalesce(sec->'items', '[]'::jsonb)) LOOP
      v_ans := p_answers->>(it->>'key');
      IF v_ans IS NULL OR NOT (coalesce(sec->'answers', '["yes","no"]'::jsonb) ? v_ans) THEN
        RAISE EXCEPTION 'Please answer every question.';
      END IF;
      v_fail := coalesce(it->>'fail_on', CASE WHEN it ? 'fail_on' THEN NULL ELSE sec->>'fail_on' END);
      IF v_fail IS NOT NULL AND v_ans = v_fail THEN
        v_out := v_out || coalesce(it->>'short', it->>'label');
      END IF;
    END LOOP;
  END LOOP;
  RETURN v_out;
END $$;

REVOKE EXECUTE ON FUNCTION public._form_today(uuid), public._form_prefill(uuid, uuid),
  public._form_first_in(uuid, uuid, date), public._daily_check_failed(jsonb, jsonb)
  FROM PUBLIC, anon, authenticated;

-- ── Old generic forms: only plain forms go through the old submit ───────────
CREATE OR REPLACE FUNCTION public.employee_submit_workflow_form(p_company_id uuid, p_employee_id uuid, p_template_id uuid, p_data jsonb, p_job_id uuid DEFAULT NULL::uuid, p_site_id uuid DEFAULT NULL::uuid, p_session_token text DEFAULT NULL::text)
 RETURNS workflow_form_submissions
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET row_security TO 'off'
AS $function$
declare
  v_row public.workflow_form_submissions;
begin
  PERFORM public._assert_worker_access(p_company_id, p_employee_id, p_session_token);

  if not public._employee_valid(p_company_id, p_employee_id) then
    raise exception 'invalid employee';
  end if;

  if not exists (
    select 1 from public.workflow_form_templates t
    where t.id = p_template_id and t.company_id = p_company_id and coalesce(t.is_active, true)
      and t.kind = 'form'
  ) then
    raise exception 'template not found';
  end if;

  insert into public.workflow_form_submissions (
    company_id, template_id, submitted_by, job_id, site_id, data, submitted_at
  ) values (
    p_company_id, p_template_id, p_employee_id, p_job_id, p_site_id,
    coalesce(p_data, '{}'::jsonb), now()
  )
  returning * into v_row;

  return v_row;
end;
$function$;

-- ═════════════════════════ Daily PPE check ═════════════════════════════════

-- Today's check for this worker: the form, their details filled in, and whether it is done.
-- NULL when the company has no daily check switched on.
CREATE OR REPLACE FUNCTION public.employee_daily_check_today(p_company_id uuid, p_employee_id uuid, p_session_token text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_tid uuid; v_name text; v_config jsonb; v_day date; v_sid uuid; v_status text; v_failed text[]; v_at timestamptz;
BEGIN
  PERFORM public._assert_worker_access(p_company_id, p_employee_id, p_session_token);
  SELECT id, name, config INTO v_tid, v_name, v_config FROM public.workflow_form_templates
   WHERE company_id = p_company_id AND kind = 'daily_check' AND coalesce(is_active, true)
   ORDER BY created_at LIMIT 1;
  IF v_tid IS NULL THEN RETURN NULL; END IF;
  v_day := public._form_today(p_company_id);
  SELECT id, status, failed_items, submitted_at INTO v_sid, v_status, v_failed, v_at
    FROM public.workflow_form_submissions
   WHERE template_id = v_tid AND submitted_by = p_employee_id AND form_date = v_day
     AND status IN ('to_verify', 'cleared', 'not_cleared')
   LIMIT 1;
  RETURN jsonb_build_object(
    'template_id', v_tid, 'name', v_name, 'config', v_config, 'day', v_day,
    'clocked_in_at', public._form_first_in(p_company_id, p_employee_id, v_day),
    'prefill', public._form_prefill(p_company_id, p_employee_id),
    'submission_id', v_sid, 'status', v_status, 'failed_items', to_jsonb(coalesce(v_failed, '{}')), 'submitted_at', v_at);
END $$;

CREATE OR REPLACE FUNCTION public.employee_submit_daily_check(
  p_company_id uuid, p_employee_id uuid, p_session_token text,
  p_template_id uuid, p_answers jsonb, p_signature text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_config jsonb; v_day date; v_failed text[]; v_pre jsonb; v_id uuid; v_mgr uuid; v_mgr_user uuid;
BEGIN
  PERFORM public._assert_worker_access(p_company_id, p_employee_id, p_session_token);
  IF NOT public._employee_valid(p_company_id, p_employee_id) THEN RAISE EXCEPTION 'invalid employee'; END IF;
  SELECT config INTO v_config FROM public.workflow_form_templates
   WHERE id = p_template_id AND company_id = p_company_id AND kind = 'daily_check' AND coalesce(is_active, true);
  IF v_config IS NULL THEN RAISE EXCEPTION 'This form is not available.'; END IF;
  IF NOT public._form_signature_ok(p_signature) THEN RAISE EXCEPTION 'Please sign before you submit.'; END IF;

  v_failed := public._daily_check_failed(v_config, coalesce(p_answers, '{}'::jsonb));
  v_day := public._form_today(p_company_id);
  v_pre := public._form_prefill(p_company_id, p_employee_id);

  INSERT INTO public.workflow_form_submissions
    (company_id, template_id, submitted_by, site_id, data, submitted_at, form_date, status, failed_items)
  VALUES (p_company_id, p_template_id, p_employee_id, NULL,
    jsonb_build_object('employee', v_pre, 'answers', p_answers, 'signature', p_signature,
                       'clocked_in_at', public._form_first_in(p_company_id, p_employee_id, v_day)),
    now(), v_day, 'to_verify', v_failed)
  ON CONFLICT (template_id, submitted_by, form_date) WHERE status IN ('to_verify', 'cleared', 'not_cleared') DO NOTHING
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN RAISE EXCEPTION 'You already did today''s PPE check.'; END IF;

  -- Tell the supervisor there is a check to verify.
  SELECT m.id, m.user_id INTO v_mgr, v_mgr_user FROM public.employees e JOIN public.employees m ON m.id = e.manager_id
   WHERE e.id = p_employee_id AND m.is_active;
  IF v_mgr IS NOT NULL THEN
    INSERT INTO public.app_notifications (company_id, audience, recipient_employee_id, recipient_auth_user_id,
      type, title, body, ref_type, ref_id, dedupe_key, data)
    VALUES (p_company_id, 'employee', v_mgr, v_mgr_user, 'ppe_to_verify', 'PPE check to verify',
      (v_pre->>'name') || CASE WHEN cardinality(v_failed) > 0 THEN ' · ' || cardinality(v_failed) || ' item(s) No: ' || array_to_string(v_failed, ', ') ELSE ' · all good' END,
      'workflow_form_submission', v_id::text, 'ppe_verify:' || v_id, '{}'::jsonb)
    ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;
  END IF;
  -- Failed items: flag to the office straight away.
  IF cardinality(v_failed) > 0 THEN
    PERFORM public._notify_office(p_company_id, 'ppe_failed', 'PPE check: ' || cardinality(v_failed) || ' item(s) failed',
      (v_pre->>'name') || ': ' || array_to_string(v_failed, ', '), 'workflow_form_submission', v_id::text, 'ppe_failed:' || v_id, '{}'::jsonb);
  END IF;
  RETURN jsonb_build_object('id', v_id, 'failed_items', to_jsonb(v_failed));
END $$;

-- Supervisor on the phone: their team's checks for a day.
CREATE OR REPLACE FUNCTION public.employee_team_daily_checks(p_company_id uuid, p_employee_id uuid, p_session_token text DEFAULT NULL, p_day date DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_tid uuid; v_day date;
BEGIN
  PERFORM public._assert_worker_access(p_company_id, p_employee_id, p_session_token);
  SELECT id INTO v_tid FROM public.workflow_form_templates
   WHERE company_id = p_company_id AND kind = 'daily_check' AND coalesce(is_active, true) ORDER BY created_at LIMIT 1;
  IF v_tid IS NULL THEN RETURN '[]'::jsonb; END IF;
  v_day := coalesce(p_day, public._form_today(p_company_id));
  RETURN coalesce((
    SELECT jsonb_agg(r ORDER BY (r->>'status') = 'to_verify' DESC, r->>'name') FROM (
      SELECT jsonb_build_object(
        'employee_id', e.id, 'name', trim(concat_ws(' ', e.name, e.surname)),
        'number', coalesce(nullif(trim(e.employee_number), ''), nullif(trim(e.employee_code), '')),
        'clocked_in_at', public._form_first_in(p_company_id, e.id, v_day),
        'submission_id', s.id, 'status', s.status, 'submitted_at', s.submitted_at,
        'failed_items', to_jsonb(coalesce(s.failed_items, '{}'))) r
      FROM public.employees e
      LEFT JOIN public.workflow_form_submissions s ON s.template_id = v_tid AND s.submitted_by = e.id
        AND s.form_date = v_day AND s.status IN ('to_verify', 'cleared', 'not_cleared')
      WHERE e.company_id = p_company_id AND e.manager_id = p_employee_id AND e.is_active
    ) x), '[]'::jsonb);
END $$;

-- One form with its answers: the person who filled it in, their supervisor, or the presenter / attendees of a talk.
CREATE OR REPLACE FUNCTION public.employee_get_form(p_company_id uuid, p_employee_id uuid, p_session_token text, p_submission_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE s public.workflow_form_submissions%ROWTYPE; t public.workflow_form_templates%ROWTYPE; v_ok boolean;
BEGIN
  PERFORM public._assert_worker_access(p_company_id, p_employee_id, p_session_token);
  SELECT * INTO s FROM public.workflow_form_submissions WHERE id = p_submission_id AND company_id = p_company_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Form not found.'; END IF;
  SELECT * INTO t FROM public.workflow_form_templates WHERE id = s.template_id;
  v_ok := s.submitted_by = p_employee_id
    OR EXISTS (SELECT 1 FROM public.employees e WHERE e.id = s.submitted_by AND e.manager_id = p_employee_id)
    OR (t.kind = 'register' AND EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(s.data->'attendees', '[]'::jsonb)) a
                                        WHERE a->>'employee_id' = p_employee_id::text));
  IF NOT v_ok THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  RETURN jsonb_build_object(
    'id', s.id, 'template_id', t.id, 'kind', t.kind, 'name', t.name, 'config', t.config,
    'form_date', s.form_date, 'status', s.status, 'submitted_by', s.submitted_by, 'submitted_at', s.submitted_at,
    'failed_items', to_jsonb(s.failed_items), 'verification', s.verification, 'signoff', s.signoff,
    -- Never send other people's ID / phone numbers to a phone.
    'data', CASE WHEN t.kind = 'register' THEN s.data || jsonb_build_object('attendees', coalesce((
        SELECT jsonb_agg(a - 'id_number' - 'phone' ORDER BY o) FROM jsonb_array_elements(coalesce(s.data->'attendees', '[]'::jsonb)) WITH ORDINALITY x(a, o)), '[]'::jsonb))
      ELSE s.data END);
END $$;

-- Shared by the supervisor (phone) and the office (screen).
CREATE OR REPLACE FUNCTION public._verify_daily_check(p_submission_id uuid, p_answers jsonb, p_comment text, p_signature text,
  p_by_employee uuid, p_by_user uuid, p_by_name text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE s public.workflow_form_submissions%ROWTYPE; v_config jsonb; it jsonb; v_cleared boolean; v_status text;
BEGIN
  SELECT * INTO s FROM public.workflow_form_submissions WHERE id = p_submission_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Form not found.'; END IF;
  IF s.status <> 'to_verify' THEN RAISE EXCEPTION 'This check was already verified.'; END IF;
  SELECT config INTO v_config FROM public.workflow_form_templates WHERE id = s.template_id AND kind = 'daily_check';
  IF v_config IS NULL THEN RAISE EXCEPTION 'Form not found.'; END IF;
  FOR it IN SELECT * FROM jsonb_array_elements(coalesce(v_config->'verify', '[]'::jsonb)) LOOP
    IF coalesce(p_answers->>(it->>'key'), '') NOT IN ('yes', 'no') THEN RAISE EXCEPTION 'Please answer every question.'; END IF;
  END LOOP;
  IF NOT public._form_signature_ok(p_signature) THEN RAISE EXCEPTION 'Please sign before you save.'; END IF;
  v_cleared := coalesce(p_answers->>'cleared', 'yes') = 'yes';
  v_status := CASE WHEN v_cleared THEN 'cleared' ELSE 'not_cleared' END;
  UPDATE public.workflow_form_submissions SET
    status = v_status, verified_at = now(), verified_by_employee = p_by_employee, verified_by_user = p_by_user, updated_at = now(),
    verification = jsonb_build_object('answers', p_answers, 'comment', nullif(trim(coalesce(p_comment, '')), ''),
                                      'signature', p_signature, 'name', p_by_name, 'at', now())
  WHERE id = s.id;
  IF NOT v_cleared THEN
    PERFORM public._notify_office(s.company_id, 'ppe_not_cleared', 'Not cleared to work',
      coalesce(s.data->'employee'->>'name', 'A worker') || ' was not cleared to work after the PPE check.',
      'workflow_form_submission', s.id::text, 'ppe_not_cleared:' || s.id, '{}'::jsonb);
  END IF;
  RETURN jsonb_build_object('status', v_status);
END $$;
REVOKE EXECUTE ON FUNCTION public._verify_daily_check(uuid, jsonb, text, text, uuid, uuid, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.employee_verify_daily_check(p_company_id uuid, p_employee_id uuid, p_session_token text,
  p_submission_id uuid, p_answers jsonb, p_comment text, p_signature text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_name text;
BEGIN
  PERFORM public._assert_worker_access(p_company_id, p_employee_id, p_session_token);
  IF NOT EXISTS (SELECT 1 FROM public.workflow_form_submissions s JOIN public.employees e ON e.id = s.submitted_by
                 WHERE s.id = p_submission_id AND s.company_id = p_company_id AND e.manager_id = p_employee_id) THEN
    RAISE EXCEPTION 'Only this person''s supervisor can verify.';
  END IF;
  SELECT trim(concat_ws(' ', name, surname)) INTO v_name FROM public.employees WHERE id = p_employee_id;
  RETURN public._verify_daily_check(p_submission_id, p_answers, p_comment, p_signature, p_employee_id, auth.uid(), v_name);
END $$;

CREATE OR REPLACE FUNCTION public.hr_verify_daily_check(p_submission_id uuid, p_answers jsonb, p_comment text, p_signature text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_company uuid; v_emp uuid; v_name text;
BEGIN
  SELECT company_id INTO v_company FROM public.workflow_form_submissions WHERE id = p_submission_id;
  IF v_company IS NULL OR auth.uid() IS NULL OR v_company NOT IN (SELECT public._office_company_ids()) THEN
    RAISE EXCEPTION 'NOT_ALLOWED';
  END IF;
  SELECT id, trim(concat_ws(' ', name, surname)) INTO v_emp, v_name FROM public.employees
   WHERE company_id = v_company AND user_id = auth.uid() LIMIT 1;
  RETURN public._verify_daily_check(p_submission_id, p_answers, p_comment, p_signature, v_emp, auth.uid(), coalesce(v_name, 'Office'));
END $$;

-- Office: nudge people who clocked in but have not done today's check (in-app notification).
CREATE OR REPLACE FUNCTION public.hr_remind_daily_check(p_company_id uuid, p_employee_ids uuid[])
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_tid uuid; v_day date; v_n integer;
BEGIN
  IF auth.uid() IS NULL OR p_company_id NOT IN (SELECT public._office_company_ids()) THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  SELECT id INTO v_tid FROM public.workflow_form_templates
   WHERE company_id = p_company_id AND kind = 'daily_check' AND coalesce(is_active, true) ORDER BY created_at LIMIT 1;
  IF v_tid IS NULL THEN RAISE EXCEPTION 'No daily check is set up.'; END IF;
  v_day := public._form_today(p_company_id);
  INSERT INTO public.app_notifications (company_id, audience, recipient_employee_id, recipient_auth_user_id,
    type, title, body, ref_type, ref_id, dedupe_key, data)
  SELECT p_company_id, 'employee', e.id, e.user_id, 'ppe_check_reminder', 'Daily PPE check',
    'Please do today''s PPE check in KaiSync (Forms).', 'form', v_tid::text,
    'ppe_remind:' || v_tid || ':' || e.id || ':' || to_char(now(), 'YYYYMMDDHH24MI'), '{}'::jsonb
  FROM public.employees e
  WHERE e.company_id = p_company_id AND e.id = ANY (p_employee_ids) AND e.is_active
  ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  INSERT INTO public.workflow_form_reminders (company_id, template_id, employee_id, day, sent_at, sent_by)
  SELECT p_company_id, v_tid, e.id, v_day, now(), auth.uid()
  FROM public.employees e WHERE e.company_id = p_company_id AND e.id = ANY (p_employee_ids) AND e.is_active
  ON CONFLICT (template_id, employee_id, day) DO UPDATE SET sent_at = now(), sent_by = auth.uid();
  RETURN v_n;
END $$;

-- ═════════════════════════ Toolbox talk register ═══════════════════════════

CREATE OR REPLACE FUNCTION public.employee_register_start(p_company_id uuid, p_employee_id uuid, p_session_token text,
  p_template_id uuid, p_topic text, p_site text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_pre jsonb; v_id uuid;
BEGIN
  PERFORM public._assert_worker_access(p_company_id, p_employee_id, p_session_token);
  IF NOT public._employee_valid(p_company_id, p_employee_id) THEN RAISE EXCEPTION 'invalid employee'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.workflow_form_templates WHERE id = p_template_id AND company_id = p_company_id
                 AND kind = 'register' AND coalesce(is_active, true)) THEN
    RAISE EXCEPTION 'This form is not available.';
  END IF;
  IF length(trim(coalesce(p_topic, ''))) < 2 THEN RAISE EXCEPTION 'Please type the topic.'; END IF;
  v_pre := public._form_prefill(p_company_id, p_employee_id);
  INSERT INTO public.workflow_form_submissions (company_id, template_id, submitted_by, data, submitted_at, form_date, status)
  VALUES (p_company_id, p_template_id, p_employee_id,
    jsonb_build_object('topic', left(trim(p_topic), 200),
      'site', coalesce(nullif(left(trim(coalesce(p_site, '')), 120), ''), v_pre->>'site'),
      'presenter', v_pre->>'name', 'presenter_id', p_employee_id, 'attendees', '[]'::jsonb),
    now(), public._form_today(p_company_id), 'open')
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

-- The presenter's people list: everyone active, the ones clocked in at the same site first. Names only.
CREATE OR REPLACE FUNCTION public.employee_register_people(p_company_id uuid, p_employee_id uuid, p_session_token text, p_submission_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE s public.workflow_form_submissions%ROWTYPE; v_day date; v_site text;
BEGIN
  PERFORM public._assert_worker_access(p_company_id, p_employee_id, p_session_token);
  SELECT * INTO s FROM public.workflow_form_submissions WHERE id = p_submission_id AND company_id = p_company_id;
  IF NOT FOUND OR s.submitted_by <> p_employee_id THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  v_day := s.form_date;
  v_site := s.data->>'site';
  RETURN coalesce((
    SELECT jsonb_agg(r ORDER BY (r->>'clocked_in')::boolean DESC, (r->>'same_site')::boolean DESC, r->>'name') FROM (
      SELECT jsonb_build_object('employee_id', e.id, 'name', trim(concat_ws(' ', e.name, e.surname)),
        'number', coalesce(nullif(trim(e.employee_number), ''), nullif(trim(e.employee_code), '')),
        'site', coalesce(b.name, nullif(trim(e.branch), '')),
        'same_site', coalesce(lower(coalesce(b.name, e.branch)) = lower(v_site), false),
        'clocked_in', public._form_first_in(p_company_id, e.id, v_day) IS NOT NULL) r
      FROM public.employees e LEFT JOIN public.branches b ON b.id = e.branch_id
      WHERE e.company_id = p_company_id AND e.is_active
    ) x), '[]'::jsonb);
END $$;

-- Add a person to the register (presenter only, while open). Either an employee, or typed in by hand.
CREATE OR REPLACE FUNCTION public.employee_register_add(p_company_id uuid, p_employee_id uuid, p_session_token text,
  p_submission_id uuid, p_person_id uuid, p_manual jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE s public.workflow_form_submissions%ROWTYPE; v_row jsonb; v_name text;
BEGIN
  PERFORM public._assert_worker_access(p_company_id, p_employee_id, p_session_token);
  SELECT * INTO s FROM public.workflow_form_submissions WHERE id = p_submission_id AND company_id = p_company_id FOR UPDATE;
  IF NOT FOUND OR s.submitted_by <> p_employee_id THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  IF s.status <> 'open' THEN RAISE EXCEPTION 'This register was already sent for sign-off.'; END IF;
  IF p_person_id IS NOT NULL THEN
    SELECT trim(concat_ws(' ', name, surname)) INTO v_name FROM public.employees
     WHERE id = p_person_id AND company_id = p_company_id AND is_active;
    IF v_name IS NULL THEN RAISE EXCEPTION 'Person not found.'; END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(s.data->'attendees', '[]'::jsonb)) a WHERE a->>'employee_id' = p_person_id::text) THEN
      RETURN NULL;
    END IF;
    v_row := jsonb_build_object('key', p_person_id::text, 'employee_id', p_person_id, 'name', v_name);
  ELSE
    v_name := left(trim(coalesce(p_manual->>'name', '')), 120);
    IF length(v_name) < 2 THEN RAISE EXCEPTION 'Please type their name.'; END IF;
    v_row := jsonb_build_object('key', 'm-' || gen_random_uuid(), 'name', v_name, 'manual', true,
      'id_number', nullif(left(trim(coalesce(p_manual->>'id_number', '')), 40), ''),
      'phone', nullif(left(trim(coalesce(p_manual->>'phone', '')), 40), ''));
  END IF;
  UPDATE public.workflow_form_submissions
     SET data = jsonb_set(data, '{attendees}', coalesce(data->'attendees', '[]'::jsonb) || jsonb_build_array(v_row)), updated_at = now()
   WHERE id = s.id;
  IF p_person_id IS NOT NULL AND p_person_id <> p_employee_id THEN
    INSERT INTO public.app_notifications (company_id, audience, recipient_employee_id, recipient_auth_user_id,
      type, title, body, ref_type, ref_id, dedupe_key, data)
    SELECT p_company_id, 'employee', e.id, e.user_id, 'toolbox_talk_sign', 'Sign the toolbox talk register',
      coalesce(s.data->>'topic', 'Toolbox talk') || ' · ' || coalesce(s.data->>'presenter', ''),
      'workflow_form_submission', s.id::text, 'talk_sign:' || s.id || ':' || e.id, '{}'::jsonb
    FROM public.employees e WHERE e.id = p_person_id
    ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;
  END IF;
  RETURN v_row - 'id_number' - 'phone';
END $$;

CREATE OR REPLACE FUNCTION public.employee_register_remove(p_company_id uuid, p_employee_id uuid, p_session_token text,
  p_submission_id uuid, p_key text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE s public.workflow_form_submissions%ROWTYPE;
BEGIN
  PERFORM public._assert_worker_access(p_company_id, p_employee_id, p_session_token);
  SELECT * INTO s FROM public.workflow_form_submissions WHERE id = p_submission_id AND company_id = p_company_id FOR UPDATE;
  IF NOT FOUND OR s.submitted_by <> p_employee_id THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  IF s.status <> 'open' THEN RAISE EXCEPTION 'This register was already sent for sign-off.'; END IF;
  UPDATE public.workflow_form_submissions SET updated_at = now(), data = jsonb_set(data, '{attendees}', coalesce((
    SELECT jsonb_agg(a ORDER BY o) FROM jsonb_array_elements(coalesce(data->'attendees', '[]'::jsonb)) WITH ORDINALITY x(a, o)
    WHERE a->>'key' <> p_key), '[]'::jsonb))
  WHERE id = s.id;
END $$;

-- Sign: the presenter for anyone on the list (passing the phone round), or a person for themselves on their own phone.
CREATE OR REPLACE FUNCTION public.employee_register_sign(p_company_id uuid, p_employee_id uuid, p_session_token text,
  p_submission_id uuid, p_key text, p_signature text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE s public.workflow_form_submissions%ROWTYPE; v_found boolean;
BEGIN
  PERFORM public._assert_worker_access(p_company_id, p_employee_id, p_session_token);
  SELECT * INTO s FROM public.workflow_form_submissions WHERE id = p_submission_id AND company_id = p_company_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Register not found.'; END IF;
  IF s.status <> 'open' THEN RAISE EXCEPTION 'This register is closed.'; END IF;
  IF s.submitted_by <> p_employee_id AND p_key <> p_employee_id::text THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  IF NOT public._form_signature_ok(p_signature) THEN RAISE EXCEPTION 'Please sign first.'; END IF;
  SELECT EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(s.data->'attendees', '[]'::jsonb)) a WHERE a->>'key' = p_key) INTO v_found;
  IF NOT v_found THEN RAISE EXCEPTION 'This person is not on the register.'; END IF;
  UPDATE public.workflow_form_submissions SET updated_at = now(), data = jsonb_set(data, '{attendees}', (
    SELECT jsonb_agg(CASE WHEN a->>'key' = p_key
      THEN a || jsonb_build_object('signature', p_signature, 'signed_at', now(),
                                   'signed_on', CASE WHEN s.submitted_by = p_employee_id AND p_key <> p_employee_id::text THEN 'presenter' ELSE 'own' END)
      ELSE a END ORDER BY o)
    FROM jsonb_array_elements(data->'attendees') WITH ORDINALITY x(a, o)))
  WHERE id = s.id;
END $$;

CREATE OR REPLACE FUNCTION public.employee_register_send(p_company_id uuid, p_employee_id uuid, p_session_token text, p_submission_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE s public.workflow_form_submissions%ROWTYPE; v_signed int;
BEGIN
  PERFORM public._assert_worker_access(p_company_id, p_employee_id, p_session_token);
  SELECT * INTO s FROM public.workflow_form_submissions WHERE id = p_submission_id AND company_id = p_company_id FOR UPDATE;
  IF NOT FOUND OR s.submitted_by <> p_employee_id THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  IF s.status <> 'open' THEN RAISE EXCEPTION 'This register was already sent.'; END IF;
  SELECT count(*) INTO v_signed FROM jsonb_array_elements(coalesce(s.data->'attendees', '[]'::jsonb)) a WHERE a ? 'signature';
  IF v_signed = 0 THEN RAISE EXCEPTION 'Nobody has signed yet.'; END IF;
  UPDATE public.workflow_form_submissions SET status = 'to_sign', updated_at = now() WHERE id = s.id;
  PERFORM public._notify_office(p_company_id, 'toolbox_talk_signoff', 'Toolbox talk to sign off',
    coalesce(s.data->>'topic', 'Toolbox talk') || ' · ' || coalesce(s.data->>'site', '') || ' · ' || v_signed || ' signed',
    'workflow_form_submission', s.id::text, 'talk_signoff:' || s.id, '{}'::jsonb);
END $$;

-- Office: Managing Director signs the register off.
CREATE OR REPLACE FUNCTION public.hr_register_signoff(p_submission_id uuid, p_signature text, p_name text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE s public.workflow_form_submissions%ROWTYPE; v_cfg jsonb; v_name text;
BEGIN
  SELECT * INTO s FROM public.workflow_form_submissions WHERE id = p_submission_id FOR UPDATE;
  IF NOT FOUND OR auth.uid() IS NULL OR s.company_id NOT IN (SELECT public._office_company_ids()) THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  IF s.status NOT IN ('open', 'to_sign') THEN RAISE EXCEPTION 'This register is already signed off.'; END IF;
  IF NOT public._form_signature_ok(p_signature) THEN RAISE EXCEPTION 'Please sign first.'; END IF;
  SELECT config INTO v_cfg FROM public.workflow_form_templates WHERE id = s.template_id AND kind = 'register';
  IF v_cfg IS NULL THEN RAISE EXCEPTION 'Register not found.'; END IF;
  SELECT trim(concat_ws(' ', name, surname)) INTO v_name FROM public.employees WHERE company_id = s.company_id AND user_id = auth.uid() LIMIT 1;
  UPDATE public.workflow_form_submissions SET status = 'signed', signed_off_at = now(), updated_at = now(),
    signoff = jsonb_build_object('title', coalesce(v_cfg->>'signoff_title', 'Managing Director'),
      'name', coalesce(nullif(trim(coalesce(p_name, '')), ''), v_cfg->>'signoff_name', v_name, 'Office'),
      'signed_by', v_name, 'signature', p_signature, 'at', now(), 'user_id', auth.uid())
  WHERE id = s.id;
END $$;

-- ═════════════════════════ Worker's Forms home ═════════════════════════════
-- One call for the worker's Forms screen: today's check, talks to sign, talks they run, supervisor count.
CREATE OR REPLACE FUNCTION public.employee_forms_home(p_company_id uuid, p_employee_id uuid, p_session_token text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_day date; v_reg uuid; v_team jsonb;
BEGIN
  PERFORM public._assert_worker_access(p_company_id, p_employee_id, p_session_token);
  v_day := public._form_today(p_company_id);
  SELECT id INTO v_reg FROM public.workflow_form_templates
   WHERE company_id = p_company_id AND kind = 'register' AND coalesce(is_active, true) ORDER BY created_at LIMIT 1;
  v_team := public.employee_team_daily_checks(p_company_id, p_employee_id, p_session_token, v_day);
  RETURN jsonb_build_object(
    'day', v_day,
    'me', public._form_prefill(p_company_id, p_employee_id),
    'daily', public.employee_daily_check_today(p_company_id, p_employee_id, p_session_token),
    'register_template_id', v_reg,
    'to_sign', coalesce((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'topic', s.data->>'topic', 'presenter', s.data->>'presenter', 'site', s.data->>'site'))
      FROM public.workflow_form_submissions s
      WHERE s.company_id = p_company_id AND s.status = 'open' AND s.form_date >= v_day - 1
        AND EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(s.data->'attendees', '[]'::jsonb)) a
                    WHERE a->>'employee_id' = p_employee_id::text AND NOT a ? 'signature')), '[]'::jsonb),
    'my_talks', coalesce((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'topic', s.data->>'topic', 'site', s.data->>'site', 'status', s.status,
        'form_date', s.form_date, 'people', jsonb_array_length(coalesce(s.data->'attendees', '[]'::jsonb)),
        'signed', (SELECT count(*) FROM jsonb_array_elements(coalesce(s.data->'attendees', '[]'::jsonb)) a WHERE a ? 'signature')) ORDER BY s.submitted_at DESC)
      FROM public.workflow_form_submissions s JOIN public.workflow_form_templates t ON t.id = s.template_id AND t.kind = 'register'
      WHERE s.company_id = p_company_id AND s.submitted_by = p_employee_id AND s.form_date >= v_day - 7), '[]'::jsonb),
    'team_total', jsonb_array_length(v_team),
    'team_to_verify', (SELECT count(*) FROM jsonb_array_elements(v_team) r WHERE r->>'status' = 'to_verify'));
END $$;

-- ═════════════════════════ The two Winterstech forms ═══════════════════════
-- Winterstech (live company, only visible once Paperless forms is on) and Ironvale (test company).
DO $seed$
DECLARE c uuid; v_ppe jsonb; v_talk jsonb;
BEGIN
  v_ppe := $json${
    "doc_title": "Daily PPE Inspection & Compliance Checklist",
    "purpose": "To ensure employees wear the correct PPE, inspect it for defects and meet workplace safety requirements before commencing work.",
    "prompt_after_clock_in": true,
    "sections": [
      {"key": "ppe", "title": "Daily PPE inspection checklist", "hint": "Choose N/A only where the item is not required for your task today.",
       "answers": ["yes", "no", "na"], "fail_on": "no", "items": [
        {"key": "boots", "label": "Safety boots worn and in good condition", "short": "Safety boots"},
        {"key": "overalls", "label": "Protective overalls / workwear worn", "short": "Overalls"},
        {"key": "helmet", "label": "Safety helmet worn where required", "short": "Safety helmet"},
        {"key": "gloves", "label": "Safety gloves available and in good condition", "short": "Gloves"},
        {"key": "goggles", "label": "Safety goggles / protective glasses worn where required", "short": "Goggles"},
        {"key": "hearing", "label": "Hearing protection available where required", "short": "Hearing protection"},
        {"key": "mask", "label": "Dust mask / respirator available where required", "short": "Dust mask"},
        {"key": "vest", "label": "Reflective vest worn where required", "short": "Reflective vest"},
        {"key": "face_shield", "label": "Face shield available for applicable tasks", "short": "Face shield"},
        {"key": "fall", "label": "Fall protection equipment inspected where applicable", "short": "Fall protection"}]},
      {"key": "condition", "title": "PPE condition assessment", "answers": ["yes", "no"], "fail_on": "no", "items": [
        {"key": "clean", "label": "PPE is clean and properly maintained", "short": "PPE not clean"},
        {"key": "no_damage", "label": "PPE has no visible damage or defects", "short": "PPE damaged"},
        {"key": "fits", "label": "PPE fits correctly and is suitable for the employee", "short": "PPE does not fit"},
        {"key": "suitable", "label": "PPE is suitable for today's assigned duties", "short": "PPE not suitable"},
        {"key": "reported", "label": "Damaged, missing or defective PPE has been reported", "short": "Not reported", "fail_on": null}]}
    ],
    "declaration": "I confirm that I have inspected my PPE before commencing work, understand the importance of wearing the correct PPE, will use it correctly throughout my working hours, and will immediately report any damaged, missing or defective equipment. I will not proceed with a task if required PPE is unavailable or unsafe.",
    "verify": [
      {"key": "completed", "label": "PPE inspection completed"},
      {"key": "defect_reported", "label": "Defective PPE reported"},
      {"key": "replacement", "label": "Replacement PPE required"},
      {"key": "cleared", "label": "Employee cleared to work"}],
    "note": "IMPORTANT: PPE requirements must be determined by the task-specific risk assessment and applicable site rules. This checklist does not replace task-specific safety procedures.",
    "footer": "WBE | Daily PPE Inspection Record"
  }$json$::jsonb;
  v_talk := $json${
    "doc_title": "Toolbox Talk Register",
    "signoff_title": "Managing Director",
    "signoff_name": "Mr WB Mpofu",
    "columns": ["Employees", "ID/Passport number", "Contact numbers", "Signature"]
  }$json$::jsonb;

  FOREACH c IN ARRAY ARRAY['a3453fd7-d217-42a9-b89a-b61fce77b2fd'::uuid, 'ac99a73d-3768-4191-b8c3-550802d1ae26'::uuid] LOOP
    IF NOT EXISTS (SELECT 1 FROM public.workflow_form_templates WHERE company_id = c AND kind = 'daily_check') THEN
      INSERT INTO public.workflow_form_templates (company_id, name, description, fields, is_active, kind, config)
      VALUES (c, 'Daily PPE check', 'Check your PPE after you clock in. Your supervisor verifies it.', '[]'::jsonb, true, 'daily_check', v_ppe);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.workflow_form_templates WHERE company_id = c AND kind = 'register') THEN
      INSERT INTO public.workflow_form_templates (company_id, name, description, fields, is_active, kind, config)
      VALUES (c, 'Toolbox talk register', 'Presenter records the talk; everyone who attended signs.', '[]'::jsonb, true, 'register',
        CASE WHEN c = 'ac99a73d-3768-4191-b8c3-550802d1ae26' THEN v_talk - 'signoff_name' ELSE v_talk END);
    END IF;
  END LOOP;
END $seed$;
