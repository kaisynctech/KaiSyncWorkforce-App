-- Employee app: return the employee's work days per week so leave days are counted on their own work week.
CREATE OR REPLACE FUNCTION public.employee_get_my_leave_balances(p_company_id uuid, p_employee_id uuid, p_session_token text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE ls jsonb; wd int;
BEGIN
  PERFORM public._assert_worker_access(p_company_id, p_employee_id, p_session_token);
  SELECT coalesce(work_days_weekly, 5) INTO wd FROM public.employees WHERE id = p_employee_id AND company_id = p_company_id AND is_active;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Employee not found in company';
  END IF;
  SELECT coalesce(leave_settings, '{}'::jsonb) INTO ls FROM public.company_settings WHERE company_id = p_company_id;
  ls := coalesce(ls, '{}'::jsonb);
  RETURN json_build_object(
    'show', coalesce((ls->>'show_balances_to_employees')::boolean, true),
    'allow_negative', coalesce((ls->>'allow_negative')::boolean, false),
    'min_notice_days', CASE WHEN (ls->>'min_notice_days') ~ '^\d+$' THEN (ls->>'min_notice_days')::int ELSE 0 END,
    'work_days_weekly', wd,
    'balances', CASE WHEN coalesce((ls->>'show_balances_to_employees')::boolean, true) THEN (
      SELECT coalesce(json_agg(json_build_object('leave_type', t.lt, 'annual', x.annual_days, 'entitled', x.entitled,
        'carried', x.carried_eff, 'carried_expires_on', x.carried_expires_on, 'used', x.used, 'remaining', x.remaining,
        'expires_on', x.expires_on, 'year_start', x.year_start, 'year_end', x.year_end)), '[]'::json)
        FROM public._leave_types_on(p_company_id) t(lt) CROSS JOIN LATERAL public._leave_balance(p_employee_id, t.lt) x)
      ELSE '[]'::json END);
END $function$;
