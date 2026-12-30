-- Forgot to clock in: a worker's own timesheet waits for HR (31 Dec 2026).
-- Until now a worker could add a whole day (time in and time out) from the phone and it went straight into
-- attendance and payroll. Now it is a request that HR approves or declines in Attendance › Needs attention.
-- HR and managers still add timesheets straight away. Undo: maintenance/20261231230000_timesheet_requests_UNDO.sql

CREATE TABLE IF NOT EXISTS public.timesheet_requests (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id   uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  employee_id  uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  work_date    date NOT NULL,
  time_in      timestamptz NOT NULL,
  time_out     timestamptz NOT NULL,
  reason       text CHECK (reason IS NULL OR char_length(reason) <= 400),
  status       text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'approved', 'declined')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  decided_by   uuid,
  decided_at   timestamptz,
  hr_note      text CHECK (hr_note IS NULL OR char_length(hr_note) <= 300),
  in_punch_id  uuid,
  out_punch_id uuid,
  CHECK (time_out > time_in)
);
CREATE UNIQUE INDEX IF NOT EXISTS timesheet_requests_one_waiting ON public.timesheet_requests (employee_id, work_date) WHERE status = 'waiting';
CREATE INDEX IF NOT EXISTS timesheet_requests_company_day ON public.timesheet_requests (company_id, work_date);
ALTER TABLE public.timesheet_requests ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS timesheet_requests_read ON public.timesheet_requests;
CREATE POLICY timesheet_requests_read ON public.timesheet_requests FOR SELECT TO authenticated
  USING (
    (company_id = ANY (public.user_company_ids()) AND public.role_is_hr_or_above(public.get_my_role(company_id)))
    OR EXISTS (SELECT 1 FROM public.employees e WHERE e.id = employee_id AND e.user_id = auth.uid())
  );
-- Written only through the functions below.
REVOKE ALL ON public.timesheet_requests FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.timesheet_requests FROM authenticated;
GRANT SELECT ON public.timesheet_requests TO authenticated;

CREATE OR REPLACE FUNCTION public.employee_submit_timesheet(p_company_id uuid, p_employee_id uuid, p_work_date date, p_time_in text, p_time_out text, p_notes text DEFAULT NULL::text, p_session_token text DEFAULT NULL::text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_emp          public.employees%ROWTYPE;
  v_caller_id    uuid;
  v_role         text;
  v_level        text;
  v_self         boolean;
  v_tz           text;
  v_today        date;
  v_in_time      time;
  v_out_time     time;
  v_in           timestamptz;
  v_out          timestamptz;
  v_prev_type    text;
  v_note         text;
  v_manager      uuid;
  v_in_id        uuid;
  v_out_id       uuid;
  v_in_row       public.time_punches%ROWTYPE;
  v_out_row      public.time_punches%ROWTYPE;
  v_req_id       uuid;
BEGIN
  PERFORM public._assert_worker_access(p_company_id, p_employee_id, p_session_token);

  SELECT * INTO v_emp
  FROM public.employees
  WHERE id = p_employee_id
    AND company_id = p_company_id
    AND is_active = true
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Employee not found';
  END IF;

  v_self := auth.uid() IS NOT NULL AND v_emp.user_id = auth.uid();
  v_manager := NULL;

  IF auth.uid() IS NOT NULL AND NOT v_self THEN
    SELECT role INTO v_role
    FROM public.company_relationships
    WHERE user_id = auth.uid()
      AND company_id = p_company_id
      AND is_active = true
    LIMIT 1;

    SELECT e.id, e.access_level INTO v_caller_id, v_level
    FROM public.employees e
    WHERE e.user_id = auth.uid()
      AND e.company_id = p_company_id
      AND e.is_active = true
    LIMIT 1;

    IF v_role IN ('owner', 'hr') OR v_level IN ('owner', 'hr') THEN
      v_manager := auth.uid();
    ELSIF v_role = 'manager' OR v_level = 'manager' THEN
      IF v_caller_id IS NULL THEN
        RAISE EXCEPTION 'You cannot enter a timesheet for this employee';
      END IF;
      IF NOT (
        v_emp.manager_id = v_caller_id
        OR (v_emp.manager_user_id IS NOT NULL AND v_emp.manager_user_id = auth.uid())
        OR EXISTS (
          SELECT 1
          FROM public.work_teams wt
          WHERE wt.company_id = p_company_id
            AND wt.is_active = true
            AND wt.leader_employee_id = v_caller_id
            AND p_employee_id = ANY (wt.member_ids)
        )
        OR EXISTS (
          SELECT 1
          FROM public.work_teams wt
          WHERE wt.company_id = p_company_id
            AND wt.is_active = true
            AND v_caller_id = ANY (wt.member_ids)
            AND wt.leader_employee_id = p_employee_id
        )
      ) THEN
        RAISE EXCEPTION 'You cannot enter a timesheet for this employee';
      END IF;
      v_manager := auth.uid();
    ELSE
      RAISE EXCEPTION 'You cannot enter a timesheet for this employee';
    END IF;
  END IF;

  IF p_work_date IS NULL OR p_time_in IS NULL OR p_time_out IS NULL THEN
    RAISE EXCEPTION 'Date, time in, and time out are required';
  END IF;
  IF p_time_in !~ '^\d{1,2}:\d{2}(:\d{2})?$' OR p_time_out !~ '^\d{1,2}:\d{2}(:\d{2})?$' THEN
    RAISE EXCEPTION 'Enter time in and time out as hours and minutes';
  END IF;

  BEGIN
    v_in_time := p_time_in::time;
    v_out_time := p_time_out::time;
  EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN
    RAISE EXCEPTION 'Enter time in and time out as hours and minutes';
  END;

  IF v_out_time = v_in_time THEN
    RAISE EXCEPTION 'Time out must be different from time in';
  END IF;

  SELECT coalesce(nullif(trim(cs.timezone), ''), 'Africa/Johannesburg')
  INTO v_tz
  FROM public.company_settings cs
  WHERE cs.company_id = p_company_id;
  IF v_tz IS NULL THEN
    v_tz := 'Africa/Johannesburg';
  END IF;

  BEGIN
    PERFORM (now() AT TIME ZONE v_tz);
  EXCEPTION WHEN invalid_parameter_value THEN
    v_tz := 'Africa/Johannesburg';
  END;

  v_today := (now() AT TIME ZONE v_tz)::date;
  IF p_work_date > v_today THEN
    RAISE EXCEPTION 'Choose a date that is today or earlier';
  END IF;

  v_in := (p_work_date::text || ' ' || v_in_time::text)::timestamp AT TIME ZONE v_tz;
  v_out := ((p_work_date + CASE WHEN v_out_time < v_in_time THEN 1 ELSE 0 END)::text || ' ' || v_out_time::text)::timestamp AT TIME ZONE v_tz;
  IF v_out > now() THEN
    RAISE EXCEPTION 'Time out cannot be in the future';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.leave_requests lr
    WHERE lr.company_id = p_company_id
      AND lr.employee_id = p_employee_id
      AND lr.status = 'approved'
      AND lr.start_date <= p_work_date
      AND lr.end_date >= p_work_date
  ) THEN
    RAISE EXCEPTION 'This employee is on approved leave that day';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.daily_absences da
    WHERE da.company_id = p_company_id
      AND da.employee_id = p_employee_id
      AND da.date = p_work_date
  ) THEN
    RAISE EXCEPTION 'This employee is marked absent that day';
  END IF;

  SELECT tp.type INTO v_prev_type
  FROM public.time_punches tp
  WHERE tp.company_id = p_company_id
    AND tp.employee_id = p_employee_id
    AND tp.date_time < v_in
  ORDER BY tp.date_time DESC
  LIMIT 1;

  IF v_prev_type = 'in' OR EXISTS (
    SELECT 1
    FROM public.time_punches tp
    WHERE tp.company_id = p_company_id
      AND tp.employee_id = p_employee_id
      AND tp.date_time >= v_in
      AND tp.date_time <= v_out
  ) THEN
    RAISE EXCEPTION 'This time overlaps a shift already on record';
  END IF;

  v_note := 'Manual timesheet';
  IF p_notes IS NOT NULL AND length(trim(p_notes)) > 0 THEN
    v_note := v_note || ' · ' || left(trim(p_notes), 400);
  END IF;

  -- A worker's own timesheet (forgot to clock in) waits for HR; it counts once approved (31 Dec 2026).
  -- HR and a person's manager still add a timesheet straight away, as before.
  IF v_manager IS NULL THEN
    IF EXISTS (
      SELECT 1 FROM public.timesheet_requests r
      WHERE r.employee_id = p_employee_id AND r.work_date = p_work_date AND r.status = 'waiting'
    ) THEN
      RAISE EXCEPTION 'You already sent a timesheet for this day. HR will look at it.';
    END IF;
    INSERT INTO public.timesheet_requests (company_id, employee_id, work_date, time_in, time_out, reason)
    VALUES (p_company_id, p_employee_id, p_work_date, v_in, v_out, nullif(left(trim(coalesce(p_notes, '')), 400), ''))
    RETURNING id INTO v_req_id;
    IF auth.uid() IS NOT NULL THEN
      BEGIN
        PERFORM public.write_audit_event(p_company_id, 'attendance.timesheet_requested', 'employee', p_employee_id::text, NULL,
          jsonb_build_object('work_date', p_work_date, 'time_in', v_in, 'time_out', v_out, 'request_id', v_req_id), NULL);
      EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'audit_write_failed: % %', SQLSTATE, SQLERRM;
      END;
    END IF;
    RETURN json_build_object('status', 'waiting', 'request_id', v_req_id, 'time_in', v_in, 'time_out', v_out);
  END IF;

  v_in_id := gen_random_uuid();
  v_out_id := gen_random_uuid();

  INSERT INTO public.time_punches (
    id, company_id, employee_id, type, date_time, notes, punched_by_manager_id
  ) VALUES (
    v_in_id, p_company_id, p_employee_id, 'in', v_in, v_note, v_manager
  )
  RETURNING * INTO v_in_row;

  INSERT INTO public.time_punches (
    id, company_id, employee_id, type, date_time, notes, punched_by_manager_id
  ) VALUES (
    v_out_id, p_company_id, p_employee_id, 'out', v_out, v_note, v_manager
  )
  RETURNING * INTO v_out_row;

  IF auth.uid() IS NOT NULL THEN
    PERFORM public.write_audit_event(
      p_company_id,
      'attendance.manual_timesheet',
      'employee',
      p_employee_id::text,
      NULL,
      jsonb_build_object(
        'work_date', p_work_date,
        'time_in', v_in,
        'time_out', v_out,
        'in_id', v_in_row.id,
        'out_id', v_out_row.id,
        'on_behalf', v_manager IS NOT NULL
      ),
      NULL
    );
  END IF;

  RETURN json_build_object(
    'status', 'saved',
    'in_id', v_in_row.id,
    'out_id', v_out_row.id,
    'time_in', v_in,
    'time_out', v_out
  );
END;
$function$
;

-- HR approves (the day is added to attendance and payroll) or declines a worker's timesheet.
CREATE OR REPLACE FUNCTION public.hr_decide_timesheet(p_request_id uuid, p_approve boolean, p_note text DEFAULT NULL)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  r       public.timesheet_requests%ROWTYPE;
  v_prev  text;
  v_note  text;
  v_in    uuid;
  v_out   uuid;
BEGIN
  SELECT * INTO r FROM public.timesheet_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND OR auth.uid() IS NULL OR NOT (r.company_id = ANY (public.user_company_ids()))
     OR NOT public.role_is_hr_or_above(public.get_my_role(r.company_id)) THEN
    RAISE EXCEPTION 'NOT_ALLOWED';
  END IF;
  IF r.status <> 'waiting' THEN RAISE EXCEPTION 'This was already decided.'; END IF;

  IF coalesce(p_approve, false) THEN
    -- The same checks as when it was sent: things may have changed since.
    IF EXISTS (SELECT 1 FROM public.leave_requests lr WHERE lr.company_id = r.company_id AND lr.employee_id = r.employee_id
               AND lr.status = 'approved' AND lr.start_date <= r.work_date AND lr.end_date >= r.work_date) THEN
      RAISE EXCEPTION 'This person is on approved leave that day. Decline the timesheet or change the leave first.';
    END IF;
    IF EXISTS (SELECT 1 FROM public.daily_absences da WHERE da.company_id = r.company_id AND da.employee_id = r.employee_id AND da.date = r.work_date) THEN
      RAISE EXCEPTION 'This person is marked absent that day. Remove the absence first, or decline the timesheet.';
    END IF;
    SELECT tp.type INTO v_prev FROM public.time_punches tp
     WHERE tp.company_id = r.company_id AND tp.employee_id = r.employee_id AND tp.date_time < r.time_in
     ORDER BY tp.date_time DESC LIMIT 1;
    IF v_prev = 'in' OR EXISTS (SELECT 1 FROM public.time_punches tp WHERE tp.company_id = r.company_id AND tp.employee_id = r.employee_id
                                AND tp.date_time >= r.time_in AND tp.date_time <= r.time_out) THEN
      RAISE EXCEPTION 'These times now overlap a shift already on record. Decline the timesheet, or fix the day with Correct.';
    END IF;

    v_note := 'Manual timesheet · sent by worker, approved by HR' || coalesce(' · ' || r.reason, '');
    INSERT INTO public.time_punches (id, company_id, employee_id, type, date_time, notes, punched_by_manager_id)
    VALUES (gen_random_uuid(), r.company_id, r.employee_id, 'in', r.time_in, v_note, auth.uid()) RETURNING id INTO v_in;
    INSERT INTO public.time_punches (id, company_id, employee_id, type, date_time, notes, punched_by_manager_id)
    VALUES (gen_random_uuid(), r.company_id, r.employee_id, 'out', r.time_out, v_note, auth.uid()) RETURNING id INTO v_out;
  END IF;

  UPDATE public.timesheet_requests
     SET status = CASE WHEN coalesce(p_approve, false) THEN 'approved' ELSE 'declined' END,
         decided_by = auth.uid(), decided_at = now(), hr_note = nullif(left(trim(coalesce(p_note, '')), 300), ''),
         in_punch_id = v_in, out_punch_id = v_out
   WHERE id = r.id;

  BEGIN
    PERFORM public.write_audit_event(r.company_id,
      CASE WHEN coalesce(p_approve, false) THEN 'attendance.timesheet_approved' ELSE 'attendance.timesheet_declined' END,
      'employee', r.employee_id::text,
      jsonb_build_object('work_date', r.work_date, 'time_in', r.time_in, 'time_out', r.time_out, 'reason', r.reason, 'request_id', r.id),
      jsonb_build_object('approved', coalesce(p_approve, false), 'in_id', v_in, 'out_id', v_out));
  EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'audit_write_failed: % %', SQLSTATE, SQLERRM;
  END;
  RETURN json_build_object('status', CASE WHEN coalesce(p_approve, false) THEN 'approved' ELSE 'declined' END, 'employee_id', r.employee_id, 'work_date', r.work_date);
END;
$function$;

-- The worker's own requests (last 60 days), for the phone app (sign-in or login-code session).
CREATE OR REPLACE FUNCTION public.employee_timesheet_requests(p_company_id uuid, p_employee_id uuid, p_session_token text DEFAULT NULL)
 RETURNS TABLE (id uuid, work_date date, time_in timestamptz, time_out timestamptz, reason text, status text, hr_note text, created_at timestamptz)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  PERFORM public._assert_worker_access(p_company_id, p_employee_id, p_session_token);
  RETURN QUERY
    SELECT r.id, r.work_date, r.time_in, r.time_out, r.reason, r.status, r.hr_note, r.created_at
      FROM public.timesheet_requests r
     WHERE r.company_id = p_company_id AND r.employee_id = p_employee_id AND r.work_date >= current_date - 60
     ORDER BY r.work_date DESC, r.created_at DESC
     LIMIT 50;
END;
$function$;

REVOKE ALL ON FUNCTION public.hr_decide_timesheet(uuid, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hr_decide_timesheet(uuid, boolean, text) TO authenticated;
REVOKE ALL ON FUNCTION public.employee_timesheet_requests(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.employee_timesheet_requests(uuid, uuid, text) TO anon, authenticated;
