-- Payroll follows attendance (2 Dec 2026)
-- A pending payslip keeps its amounts until it is refreshed. To refresh it on its own when someone's times change
-- (HR fixes, clock-ins, approved finish times), the app needs to know when each person's attendance last changed:
--   • time_punches.updated_at — set when a clock record is changed (new records: their created time).
--   • payroll_attendance_changes(company, month) — for each pending payslip that month: when its attendance last
--     changed and when the payslip was last worked out from attendance. Newer change = refresh it.
-- Read-only for the app; nothing about pay itself changes here.

ALTER TABLE public.time_punches ADD COLUMN IF NOT EXISTS updated_at timestamptz;
ALTER TABLE public.time_punches ALTER COLUMN updated_at SET DEFAULT now();

CREATE OR REPLACE FUNCTION public._trg_time_punch_touched()
RETURNS trigger LANGUAGE plpgsql AS $function$
BEGIN
  IF NEW.date_time IS DISTINCT FROM OLD.date_time OR NEW.type IS DISTINCT FROM OLD.type
     OR NEW.employee_id IS DISTINCT FROM OLD.employee_id THEN
    NEW.updated_at := now();
  END IF;
  RETURN NEW;
END $function$;
DROP TRIGGER IF EXISTS trg_time_punch_touched ON public.time_punches;
CREATE TRIGGER trg_time_punch_touched BEFORE UPDATE ON public.time_punches
  FOR EACH ROW EXECUTE FUNCTION public._trg_time_punch_touched();


CREATE OR REPLACE FUNCTION public.payroll_attendance_changes(p_company_id uuid, p_period_start date)
RETURNS TABLE (payment_id uuid, employee_id uuid, period_start date, period_end date, changed_at timestamptz, worked_out_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
#variable_conflict use_column
DECLARE v_from date := date_trunc('month', p_period_start)::date; v_to date := (date_trunc('month', p_period_start) + interval '1 month - 1 day')::date;
BEGIN
  IF auth.uid() IS NULL OR NOT (p_company_id = ANY (public.user_company_ids()))
     OR NOT public.role_is_hr_or_above(public.get_my_role(p_company_id)) THEN
    RAISE EXCEPTION 'NOT_ALLOWED';
  END IF;
  RETURN QUERY
  SELECT pa.id, pa.employee_id, pa.period_start, pa.period_end,
    greatest(
      (SELECT max(greatest(tp.created_at, coalesce(tp.updated_at, tp.created_at))) FROM public.time_punches tp
        WHERE tp.company_id = p_company_id AND tp.employee_id = pa.employee_id
          AND tp.date_time >= (pa.period_start::timestamp - interval '1 day') AND tp.date_time < (pa.period_end::timestamp + interval '2 days')),
      (SELECT max(greatest(ap.decided_at, ap.worker_answered_at, ap.created_at)) FROM public.attendance_approvals ap
        WHERE ap.employee_id = pa.employee_id AND ap.day BETWEEN pa.period_start AND pa.period_end)
    ),
    (SELECT max((a ->> 'at')::timestamptz) FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(pa.audit_log::jsonb) = 'array' THEN pa.audit_log::jsonb ELSE '[]'::jsonb END) a
      WHERE a ->> 'action' IN ('refreshed', 'recalculated', 'generated', 'calculated') AND (a ->> 'at') IS NOT NULL)
  FROM public.payment_approvals pa
  WHERE pa.company_id = p_company_id AND pa.status = 'pending'
    AND pa.period_start BETWEEN v_from AND v_to;
END $function$;
REVOKE ALL ON FUNCTION public.payroll_attendance_changes(uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payroll_attendance_changes(uuid, date) TO authenticated;
