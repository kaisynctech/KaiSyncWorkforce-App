-- Attendance → Needs attention (2 Dec 2026)
--  1. Working days on a shift: does it include Saturday / Sunday? (Before, an empty Saturday meant "weekday hours",
--     so there was no way to say "doesn't work Saturdays".) Only Needs attention and clock reminders read these;
--     pay is worked out exactly as before.
--  2. HR edits a person's hours in one go: only this person (they get their own shift) or everyone on that shift.
--  3. HR can mark someone "off today" without it counting as an absence.

ALTER TABLE public.employee_shift_templates
  ADD COLUMN IF NOT EXISTS works_saturday boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS works_sunday boolean NOT NULL DEFAULT false;
UPDATE public.employee_shift_templates SET works_saturday = true WHERE weekend_start_time IS NOT NULL AND NOT works_saturday;
UPDATE public.employee_shift_templates SET works_sunday = true WHERE sunday_start_time IS NOT NULL AND NOT works_sunday;

CREATE TABLE IF NOT EXISTS public.attendance_day_marks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  day date NOT NULL,
  kind text NOT NULL CHECK (kind IN ('off')),
  note text,
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (employee_id, day, kind)
);
ALTER TABLE public.attendance_day_marks ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS attendance_day_marks_read ON public.attendance_day_marks;
CREATE POLICY attendance_day_marks_read ON public.attendance_day_marks FOR SELECT TO authenticated
  USING (company_id = ANY (public.user_company_ids()));
-- Writes only through hr_mark_day_off.

-- HR saves someone's hours. p_hours: {start,end,ot_start,break_minutes,
--   sat:{works,start,end,ot_start}, sun:{works,start,end,ot_start}}. p_scope: 'person' | 'shift'.
CREATE OR REPLACE FUNCTION public.hr_save_employee_hours(p_company_id uuid, p_employee_id uuid, p_scope text, p_hours jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE e public.employees%ROWTYPE; t public.employee_shift_templates%ROWTYPE; v_tid uuid; v_users int;
  v_start time; v_end time; v_ot time; v_break int;
  v_sat boolean; v_sat_s time; v_sat_e time; v_sat_ot time;
  v_sun boolean; v_sun_s time; v_sun_e time; v_sun_ot time;
BEGIN
  IF auth.uid() IS NULL OR NOT (p_company_id = ANY (public.user_company_ids()))
     OR NOT public.role_is_hr_or_above(public.get_my_role(p_company_id)) THEN
    RAISE EXCEPTION 'NOT_ALLOWED';
  END IF;
  SELECT * INTO e FROM public.employees WHERE id = p_employee_id AND company_id = p_company_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Employee not found in this company'; END IF;
  IF p_scope NOT IN ('person', 'shift') THEN RAISE EXCEPTION 'BAD_SCOPE'; END IF;

  v_start := nullif(trim(coalesce(p_hours ->> 'start', '')), '')::time;
  v_end   := nullif(trim(coalesce(p_hours ->> 'end', '')), '')::time;
  v_ot    := nullif(trim(coalesce(p_hours ->> 'ot_start', '')), '')::time;
  v_break := greatest(coalesce((p_hours ->> 'break_minutes')::int, 0), 0);
  IF v_start IS NULL OR v_end IS NULL THEN RAISE EXCEPTION 'Monday to Friday needs a start and a finish time.'; END IF;
  v_sat := coalesce((p_hours -> 'sat' ->> 'works')::boolean, false);
  v_sun := coalesce((p_hours -> 'sun' ->> 'works')::boolean, false);
  IF v_sat THEN
    v_sat_s := nullif(trim(coalesce(p_hours -> 'sat' ->> 'start', '')), '')::time;
    v_sat_e := nullif(trim(coalesce(p_hours -> 'sat' ->> 'end', '')), '')::time;
    v_sat_ot := nullif(trim(coalesce(p_hours -> 'sat' ->> 'ot_start', '')), '')::time;
    IF v_sat_s IS NULL OR v_sat_e IS NULL THEN RAISE EXCEPTION 'Saturday needs a start and a finish time.'; END IF;
  END IF;
  IF v_sun THEN
    v_sun_s := nullif(trim(coalesce(p_hours -> 'sun' ->> 'start', '')), '')::time;
    v_sun_e := nullif(trim(coalesce(p_hours -> 'sun' ->> 'end', '')), '')::time;
    v_sun_ot := nullif(trim(coalesce(p_hours -> 'sun' ->> 'ot_start', '')), '')::time;
    IF v_sun_s IS NULL OR v_sun_e IS NULL THEN RAISE EXCEPTION 'Sunday needs a start and a finish time.'; END IF;
  END IF;

  IF e.shift_template_id IS NOT NULL THEN
    SELECT * INTO t FROM public.employee_shift_templates WHERE id = e.shift_template_id AND company_id = p_company_id;
  END IF;
  SELECT count(*) INTO v_users FROM public.employees WHERE shift_template_id = e.shift_template_id AND is_active;

  IF t.id IS NOT NULL AND (p_scope = 'shift' OR v_users <= 1) THEN
    v_tid := t.id;   -- change the shift itself (everyone on it, or only this person is on it)
  ELSE
    INSERT INTO public.employee_shift_templates (company_id, name, start_time, end_time, break_minutes, breaks,
      early_ot_start_time, weekend_early_ot_start_time, sunday_early_ot_start_time)
    VALUES (p_company_id, trim(coalesce(e.name, '') || ' ' || coalesce(e.surname, '')) || ' hours', v_start, v_end, v_break,
      coalesce(t.breaks, '[]'::jsonb), t.early_ot_start_time, t.weekend_early_ot_start_time, t.sunday_early_ot_start_time)
    RETURNING id INTO v_tid;
    UPDATE public.employees SET shift_template_id = v_tid WHERE id = e.id;
  END IF;

  UPDATE public.employee_shift_templates SET
    start_time = v_start, end_time = v_end, ot_start_time = v_ot,
    break_minutes = v_break,
    breaks = CASE WHEN v_break = coalesce(t.break_minutes, -1) THEN breaks
                  WHEN v_break > 0 THEN jsonb_build_array(jsonb_build_object('label', 'Lunch', 'minutes', v_break))
                  ELSE '[]'::jsonb END,
    works_saturday = v_sat, weekend_start_time = v_sat_s, weekend_end_time = v_sat_e, weekend_ot_start_time = v_sat_ot,
    weekend_early_ot_start_time = CASE WHEN v_sat THEN weekend_early_ot_start_time END,
    works_sunday = v_sun, sunday_start_time = v_sun_s, sunday_end_time = v_sun_e, sunday_ot_start_time = v_sun_ot,
    sunday_early_ot_start_time = CASE WHEN v_sun THEN sunday_early_ot_start_time END
  WHERE id = v_tid;

  BEGIN
    PERFORM write_audit_event(p_company_id, 'employee.hours_updated', 'employee', p_employee_id::text,
      to_jsonb(t), jsonb_build_object('scope', p_scope, 'template_id', v_tid, 'hours', p_hours));
  EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'audit_write_failed: % %', SQLSTATE, SQLERRM;
  END;
  RETURN v_tid;
END $function$;

-- HR marks a person off for a day (no reminder, not "didn't clock in"). p_off false removes the mark.
CREATE OR REPLACE FUNCTION public.hr_mark_day_off(p_company_id uuid, p_employee_id uuid, p_day date, p_off boolean, p_note text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
BEGIN
  IF auth.uid() IS NULL OR NOT (p_company_id = ANY (public.user_company_ids()))
     OR NOT public.role_is_hr_or_above(public.get_my_role(p_company_id)) THEN
    RAISE EXCEPTION 'NOT_ALLOWED';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.employees WHERE id = p_employee_id AND company_id = p_company_id) THEN
    RAISE EXCEPTION 'Employee not found in this company';
  END IF;
  IF p_off THEN
    INSERT INTO public.attendance_day_marks (company_id, employee_id, day, kind, note)
    VALUES (p_company_id, p_employee_id, p_day, 'off', nullif(trim(coalesce(p_note, '')), ''))
    ON CONFLICT (employee_id, day, kind) DO UPDATE SET note = EXCLUDED.note;
  ELSE
    DELETE FROM public.attendance_day_marks WHERE employee_id = p_employee_id AND day = p_day AND kind = 'off';
  END IF;
END $function$;

REVOKE ALL ON FUNCTION public.hr_save_employee_hours(uuid, uuid, text, jsonb), public.hr_mark_day_off(uuid, uuid, date, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hr_save_employee_hours(uuid, uuid, text, jsonb), public.hr_mark_day_off(uuid, uuid, date, boolean, text) TO authenticated;
GRANT SELECT ON public.attendance_day_marks TO authenticated;
