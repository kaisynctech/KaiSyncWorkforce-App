-- UNDO for 20261217120000_leave_rules: removes carry over, monthly build-up, the daily job and the
-- employee balances call; puts back the Part 1 versions. Saved rules stay in leave_settings but are not used.
BEGIN;
SELECT cron.unschedule('leave_daily_refresh') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'leave_daily_refresh');
DROP FUNCTION IF EXISTS public.employee_get_my_leave_balances(uuid, uuid, text);
DROP FUNCTION IF EXISTS public.leave_daily_refresh();
DROP FUNCTION IF EXISTS public.hr_leave_summary(uuid, uuid);
CREATE OR REPLACE FUNCTION public._sync_employee_leave_columns(p_employee_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE a public.employee_leave_balances; s public.employee_leave_balances; v_start date;
BEGIN
  SELECT year_start INTO v_start FROM public._leave_year_for(p_employee_id);
  SELECT * INTO a FROM public.employee_leave_balances WHERE employee_id = p_employee_id AND lower(leave_type) = 'annual leave';
  SELECT * INTO s FROM public.employee_leave_balances WHERE employee_id = p_employee_id AND lower(leave_type) = 'sick leave';
  UPDATE public.employees SET
    paid_leave_balance = CASE WHEN a.id IS NULL THEN NULL ELSE round(a.annual_days
      - CASE WHEN a.year_start IS NOT DISTINCT FROM v_start THEN a.used_before ELSE 0 END
      - public._leave_approved_days(p_employee_id, 'Annual Leave'), 2) END,
    paid_leave_expires_on = a.expires_on,
    sick_leave_balance = CASE WHEN s.id IS NULL THEN NULL ELSE round(s.annual_days
      - CASE WHEN s.year_start IS NOT DISTINCT FROM v_start THEN s.used_before ELSE 0 END
      - public._leave_approved_days(p_employee_id, 'Sick Leave'), 2) END
  WHERE id = p_employee_id;
END $$;

CREATE FUNCTION public.hr_leave_summary(p_company_id uuid, p_employee_id uuid DEFAULT NULL)
RETURNS TABLE (employee_id uuid, leave_type text, approved numeric, annual_days numeric, used_before numeric,
               expires_on date, has_row boolean, year_start date, year_end date)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
#variable_conflict use_column
BEGIN
  IF auth.uid() IS NULL OR NOT public.role_is_hr_or_above(public.get_my_role(p_company_id)) THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  RETURN QUERY
  WITH emps AS (
    SELECT e.id, y.year_start AS ys, y.year_end AS ye
      FROM public.employees e CROSS JOIN LATERAL public._leave_year_for(e.id) y
     WHERE e.company_id = p_company_id AND (p_employee_id IS NULL OR e.id = p_employee_id)
  ), appr AS (
    SELECT r.employee_id AS eid, r.leave_type AS lt, sum(r.total_days)::numeric AS days
      FROM public.leave_requests r JOIN emps ON emps.id = r.employee_id
     WHERE r.status = 'approved' AND r.start_date BETWEEN emps.ys AND emps.ye
     GROUP BY 1, 2
  ), bal AS (
    SELECT b.* FROM public.employee_leave_balances b JOIN emps ON emps.id = b.employee_id
  )
  SELECT coalesce(bal.employee_id, appr.eid), coalesce(bal.leave_type, appr.lt), coalesce(appr.days, 0),
         bal.annual_days,
         CASE WHEN bal.id IS NULL THEN 0 WHEN bal.year_start IS NOT DISTINCT FROM emps.ys THEN bal.used_before ELSE 0 END,
         bal.expires_on, bal.id IS NOT NULL, emps.ys, emps.ye
    FROM bal FULL OUTER JOIN appr ON appr.eid = bal.employee_id AND lower(trim(appr.lt)) = lower(trim(bal.leave_type))
    JOIN emps ON emps.id = coalesce(bal.employee_id, appr.eid);
END $$;

CREATE OR REPLACE FUNCTION public.hr_save_leave_settings(p_company_id uuid, p_patch jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE k text; v jsonb; r record;
BEGIN
  IF auth.uid() IS NULL OR NOT public.role_is_hr_or_above(public.get_my_role(p_company_id)) THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  IF jsonb_typeof(p_patch) <> 'object' THEN RAISE EXCEPTION 'Settings must be an object'; END IF;
  FOR k, v IN SELECT key, value FROM jsonb_each(p_patch) LOOP
    IF k = 'leave_year_mode' THEN
      IF v #>> '{}' NOT IN ('calendar', 'company', 'employee') THEN RAISE EXCEPTION 'Unknown leave year'; END IF;
    ELSIF k = 'leave_year_start' THEN
      IF NOT (v #>> '{}' ~ '^(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$') THEN RAISE EXCEPTION 'Leave year start must look like 07-01'; END IF;
    ELSIF k = 'custom_leave_types' THEN
      IF jsonb_typeof(v) <> 'array' OR jsonb_array_length(v) > 20 THEN RAISE EXCEPTION 'At most 20 additional leave types'; END IF;
    ELSIF k = 'disabled_leave_types' THEN
      IF jsonb_typeof(v) <> 'array' OR jsonb_array_length(v) > 40 THEN RAISE EXCEPTION 'Bad list of switched-off leave types'; END IF;
    ELSIF k ~ '_days$' THEN
      IF jsonb_typeof(v) NOT IN ('number', 'string') OR NOT ((v #>> '{}') ~ '^\d+$') OR (v #>> '{}')::int > 366 THEN
        RAISE EXCEPTION 'Leave days must be whole numbers from 0 to 366';
      END IF;
    ELSE
      RAISE EXCEPTION 'Unknown leave setting %', k;
    END IF;
  END LOOP;
  INSERT INTO public.company_settings (company_id, leave_settings) VALUES (p_company_id, p_patch)
  ON CONFLICT (company_id) DO UPDATE SET leave_settings = coalesce(public.company_settings.leave_settings, '{}'::jsonb) || EXCLUDED.leave_settings,
    updated_at = now();
  -- A new leave year setting: days HR typed in carry over to the (new) current leave year.
  IF p_patch ? 'leave_year_mode' OR p_patch ? 'leave_year_start' THEN
    UPDATE public.employee_leave_balances b
       SET year_start = (SELECT y.year_start FROM public._leave_year_for(b.employee_id) y)
     WHERE b.company_id = p_company_id;
  END IF;
  FOR r IN SELECT DISTINCT b.employee_id FROM public.employee_leave_balances b WHERE b.company_id = p_company_id LOOP
    PERFORM public._sync_employee_leave_columns(r.employee_id);
  END LOOP;
END $$;
REVOKE EXECUTE ON FUNCTION public.hr_leave_summary(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hr_leave_summary(uuid, uuid) TO authenticated;
DROP FUNCTION IF EXISTS public._leave_rollover(uuid);
DROP FUNCTION IF EXISTS public._leave_balance(uuid, text);
DROP FUNCTION IF EXISTS public._leave_accrual_factor(uuid, text, date, date);
DROP FUNCTION IF EXISTS public._leave_types_on(uuid);
DROP FUNCTION IF EXISTS public._leave_default_days(uuid, text);
ALTER TABLE public.employee_leave_balances DROP COLUMN IF EXISTS carried_days, DROP COLUMN IF EXISTS carried_expires_on;
DO $$ DECLARE r record; BEGIN
  FOR r IN SELECT DISTINCT employee_id FROM public.employee_leave_balances LOOP PERFORM public._sync_employee_leave_columns(r.employee_id); END LOOP;
END $$;
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261217120000';
COMMIT;
