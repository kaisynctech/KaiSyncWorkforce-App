-- End employment and reactivate (29 Dec 2026).
-- * "End employment" records the last day, the UIF reason (UI-19 codes) and a note. A last day today or earlier switches
--   the person off at once; a future last day keeps them active until then (payroll already stops after the last day).
-- * "Reactivate" is either undoing a mistake or a rehire (new start date). The last day and reason are cleared from the
--   person; every end and reactivation stays in the employment history.
-- * Only HR / owner, through these functions; both are audited.
-- Undo: 20261229210000_employment_end_UNDO.sql

ALTER TABLE public.employees
  ADD COLUMN IF NOT EXISTS termination_reason smallint,
  ADD COLUMN IF NOT EXISTS termination_note text;
ALTER TABLE public.employees DROP CONSTRAINT IF EXISTS employees_termination_reason_check;
ALTER TABLE public.employees ADD CONSTRAINT employees_termination_reason_check
  CHECK (termination_reason IS NULL OR termination_reason IN (2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15, 16));

CREATE TABLE IF NOT EXISTS public.employee_employment_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('ended', 'end_changed', 'reactivated', 'rehired')),
  event_date date NOT NULL,          -- last day (ended) or the date they are back (reactivated / rehired)
  reason smallint,
  note text,
  previous jsonb,                    -- what it was before (last day, reason, start date)
  created_by uuid,
  created_by_name text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS employee_employment_events_emp_idx ON public.employee_employment_events (employee_id, created_at DESC);
ALTER TABLE public.employee_employment_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS employment_events_hr_read ON public.employee_employment_events;
CREATE POLICY employment_events_hr_read ON public.employee_employment_events FOR SELECT
  USING (company_id = ANY (public.user_company_ids()) AND public.get_my_role(company_id) = ANY (ARRAY['owner', 'hr']));
REVOKE ALL ON public.employee_employment_events FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.employee_employment_events FROM authenticated;
GRANT SELECT ON public.employee_employment_events TO authenticated;

CREATE OR REPLACE FUNCTION public._actor_name(p_company_id uuid)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v text;
BEGIN
  IF auth.uid() IS NULL THEN RETURN NULL; END IF;
  SELECT nullif(btrim(coalesce(e.name, '') || ' ' || coalesce(e.surname, '')), '') INTO v FROM public.employees e WHERE e.user_id = auth.uid() AND e.company_id = p_company_id LIMIT 1;
  RETURN coalesce(v, initcap(public.get_my_role(p_company_id)));
END $$;
REVOKE ALL ON FUNCTION public._actor_name(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.hr_end_employment(p_company_id uuid, p_employee_id uuid, p_last_day date, p_reason integer, p_note text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE e public.employees; v_today date := (now() AT TIME ZONE 'Africa/Johannesburg')::date; v_note text := nullif(left(btrim(coalesce(p_note, '')), 500), '');
BEGIN
  IF NOT public._payroll_hr_allowed(p_company_id) THEN RAISE EXCEPTION 'NOT_ALLOWED' USING ERRCODE = '42501'; END IF;
  SELECT * INTO e FROM public.employees WHERE id = p_employee_id AND company_id = p_company_id FOR UPDATE;
  IF e.id IS NULL THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF p_reason IS NULL OR p_reason NOT IN (2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15, 16) THEN RAISE EXCEPTION 'BAD_REASON'; END IF;
  IF p_last_day IS NULL OR p_last_day < DATE '2000-01-01' OR p_last_day > v_today + 366 THEN RAISE EXCEPTION 'BAD_DATE'; END IF;
  IF e.employment_date IS NOT NULL AND p_last_day < e.employment_date THEN RAISE EXCEPTION 'BEFORE_START'; END IF;

  UPDATE public.employees SET termination_date = p_last_day, termination_reason = p_reason, termination_note = v_note WHERE id = e.id;
  INSERT INTO public.employee_employment_events (company_id, employee_id, kind, event_date, reason, note, previous, created_by, created_by_name)
  VALUES (p_company_id, e.id, CASE WHEN e.termination_date IS NULL THEN 'ended' ELSE 'end_changed' END, p_last_day, p_reason, v_note,
          jsonb_build_object('termination_date', e.termination_date, 'termination_reason', e.termination_reason, 'is_active', e.is_active),
          auth.uid(), public._actor_name(p_company_id));
  IF p_last_day <= v_today AND e.is_active THEN
    PERFORM public.set_employee_active(p_company_id, e.id, false);
  END IF;
  PERFORM public.write_audit_event(p_company_id, 'employee.employment_ended', 'employee', e.id::text,
    jsonb_build_object('termination_date', e.termination_date, 'termination_reason', e.termination_reason, 'is_active', e.is_active),
    jsonb_build_object('termination_date', p_last_day, 'termination_reason', p_reason), jsonb_build_object('note', v_note));
END $$;
REVOKE ALL ON FUNCTION public.hr_end_employment(uuid, uuid, date, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hr_end_employment(uuid, uuid, date, integer, text) TO authenticated, service_role;

-- p_new_start: NULL = undo a mistake (start date unchanged); a date = rehired from that date.
CREATE OR REPLACE FUNCTION public.hr_reactivate_employee(p_company_id uuid, p_employee_id uuid, p_new_start date, p_note text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE e public.employees; v_today date := (now() AT TIME ZONE 'Africa/Johannesburg')::date; v_note text := nullif(left(btrim(coalesce(p_note, '')), 500), '');
BEGIN
  IF NOT public._payroll_hr_allowed(p_company_id) THEN RAISE EXCEPTION 'NOT_ALLOWED' USING ERRCODE = '42501'; END IF;
  SELECT * INTO e FROM public.employees WHERE id = p_employee_id AND company_id = p_company_id FOR UPDATE;
  IF e.id IS NULL THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF e.is_active AND e.termination_date IS NULL THEN RAISE EXCEPTION 'NOT_ENDED'; END IF;
  IF p_new_start IS NOT NULL THEN
    IF p_new_start > v_today + 366 OR p_new_start < DATE '2000-01-01' THEN RAISE EXCEPTION 'BAD_DATE'; END IF;
    IF e.termination_date IS NOT NULL AND p_new_start <= e.termination_date THEN RAISE EXCEPTION 'START_BEFORE_LAST_DAY'; END IF;
  END IF;

  UPDATE public.employees SET termination_date = NULL, termination_reason = NULL, termination_note = NULL,
         employment_date = coalesce(p_new_start, employment_date)
   WHERE id = e.id;
  INSERT INTO public.employee_employment_events (company_id, employee_id, kind, event_date, note, previous, created_by, created_by_name)
  VALUES (p_company_id, e.id, CASE WHEN p_new_start IS NULL THEN 'reactivated' ELSE 'rehired' END, coalesce(p_new_start, v_today), v_note,
          jsonb_build_object('termination_date', e.termination_date, 'termination_reason', e.termination_reason, 'employment_date', e.employment_date, 'is_active', e.is_active),
          auth.uid(), public._actor_name(p_company_id));
  IF NOT e.is_active THEN PERFORM public.set_employee_active(p_company_id, e.id, true); END IF;
  PERFORM public.write_audit_event(p_company_id, 'employee.reactivated', 'employee', e.id::text,
    jsonb_build_object('termination_date', e.termination_date, 'termination_reason', e.termination_reason, 'employment_date', e.employment_date, 'is_active', e.is_active),
    jsonb_build_object('employment_date', coalesce(p_new_start, e.employment_date), 'is_active', true), jsonb_build_object('rehired', p_new_start IS NOT NULL, 'note', v_note));
END $$;
REVOKE ALL ON FUNCTION public.hr_reactivate_employee(uuid, uuid, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hr_reactivate_employee(uuid, uuid, date, text) TO authenticated, service_role;
