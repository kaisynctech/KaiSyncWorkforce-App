-- Payroll follows attendance, part 2 (2 Dec 2026): absences and leave recorded after a payslip was worked out
-- also count as changes, so the payslip refreshes (found in testing: Ironvale absences from 12 and 14 Nov were
-- never on the November payslip made on 5 Nov).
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
        WHERE ap.employee_id = pa.employee_id AND ap.day BETWEEN pa.period_start AND pa.period_end),
      (SELECT max(da.created_at) FROM public.daily_absences da
        WHERE da.employee_id = pa.employee_id AND da.date BETWEEN pa.period_start AND pa.period_end),
      (SELECT max(greatest(lr.decided_at, lr.created_at)) FROM public.leave_requests lr
        WHERE lr.employee_id = pa.employee_id AND lr.start_date <= pa.period_end AND lr.end_date >= pa.period_start)
    ),
    (SELECT max((a ->> 'at')::timestamptz) FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(pa.audit_log::jsonb) = 'array' THEN pa.audit_log::jsonb ELSE '[]'::jsonb END) a
      WHERE a ->> 'action' IN ('refreshed', 'recalculated', 'generated', 'calculated') AND (a ->> 'at') IS NOT NULL)
  FROM public.payment_approvals pa
  WHERE pa.company_id = p_company_id AND pa.status = 'pending'
    AND pa.period_start BETWEEN v_from AND v_to;
END $function$;
