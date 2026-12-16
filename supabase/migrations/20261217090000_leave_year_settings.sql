-- Leave settings under Leave: the leave year (calendar, company start date, or each employee's start date),
-- leave types, and an Excel import of balances. Used days count from the start of the current leave year.

ALTER TABLE public.employee_leave_balances ADD COLUMN IF NOT EXISTS year_start date;

-- The leave year that p_day falls in, for one employee.
CREATE OR REPLACE FUNCTION public._leave_year_for(p_employee_id uuid, p_day date DEFAULT current_date)
RETURNS TABLE (year_start date, year_end date)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  ls jsonb; v_mode text; v_md text; v_emp date; m int; d int; y int; s date;
BEGIN
  SELECT coalesce(cs.leave_settings, '{}'::jsonb), e.employment_date INTO ls, v_emp
    FROM public.employees e LEFT JOIN public.company_settings cs ON cs.company_id = e.company_id
   WHERE e.id = p_employee_id;
  ls := coalesce(ls, '{}'::jsonb);
  v_mode := coalesce(ls->>'leave_year_mode', 'calendar');
  v_md := ls->>'leave_year_start';
  IF v_mode = 'company' AND v_md ~ '^\d{2}-\d{2}$' THEN
    m := split_part(v_md, '-', 1)::int; d := split_part(v_md, '-', 2)::int;
  ELSIF v_mode = 'employee' AND v_emp IS NOT NULL THEN
    m := extract(month FROM v_emp)::int; d := extract(day FROM v_emp)::int;
  ELSE
    m := 1; d := 1;
  END IF;
  IF m < 1 OR m > 12 OR d < 1 OR d > 31 THEN m := 1; d := 1; END IF;
  y := extract(year FROM p_day)::int;
  -- Day clamped to the month (29 Feb in a short year becomes 28 Feb).
  s := make_date(y, m, 1) + (least(d, extract(day FROM (make_date(y, m, 1) + interval '1 month - 1 day'))::int) - 1);
  IF s > p_day THEN
    y := y - 1;
    s := make_date(y, m, 1) + (least(d, extract(day FROM (make_date(y, m, 1) + interval '1 month - 1 day'))::int) - 1);
  END IF;
  year_start := s;
  year_end := (s + interval '1 year' - interval '1 day')::date;
  RETURN NEXT;
END $$;
REVOKE EXECUTE ON FUNCTION public._leave_year_for(uuid, date) FROM PUBLIC, anon, authenticated;

-- Approved days of one leave type in the current leave year.
CREATE OR REPLACE FUNCTION public._leave_approved_days(p_employee_id uuid, p_leave_type text)
RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT coalesce(sum(r.total_days), 0)::numeric
    FROM public.leave_requests r, public._leave_year_for(p_employee_id) y
   WHERE r.employee_id = p_employee_id AND r.status = 'approved'
     AND lower(trim(r.leave_type)) = lower(trim(p_leave_type))
     AND r.start_date BETWEEN y.year_start AND y.year_end
$$;

-- Days typed in by HR only count for the leave year they were typed for.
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

CREATE OR REPLACE FUNCTION public.hr_save_leave_balance(
  p_employee_id uuid, p_leave_type text, p_annual_days numeric, p_used_before numeric, p_expires_on date)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_company uuid; v_start date;
BEGIN
  SELECT company_id INTO v_company FROM public.employees WHERE id = p_employee_id;
  IF v_company IS NULL THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF auth.uid() IS NULL OR NOT public.role_is_hr_or_above(public.get_my_role(v_company)) THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  IF coalesce(trim(p_leave_type), '') = '' THEN RAISE EXCEPTION 'Leave type is required'; END IF;
  IF p_annual_days IS NULL OR p_annual_days < 0 OR p_annual_days > 366 THEN RAISE EXCEPTION 'Annual days must be between 0 and 366'; END IF;
  IF coalesce(p_used_before, 0) < 0 OR coalesce(p_used_before, 0) > 366 THEN RAISE EXCEPTION 'Used days must be between 0 and 366'; END IF;
  SELECT year_start INTO v_start FROM public._leave_year_for(p_employee_id);
  INSERT INTO public.employee_leave_balances AS b (company_id, employee_id, leave_type, annual_days, used_before, expires_on, year_start, updated_by)
  VALUES (v_company, p_employee_id, trim(p_leave_type), round(p_annual_days, 2), round(coalesce(p_used_before, 0), 2), p_expires_on, v_start, auth.uid())
  ON CONFLICT (employee_id, leave_type) DO UPDATE
    SET annual_days = EXCLUDED.annual_days, used_before = EXCLUDED.used_before, expires_on = EXCLUDED.expires_on,
        year_start = EXCLUDED.year_start, updated_at = now(), updated_by = auth.uid();
END $$;

CREATE OR REPLACE FUNCTION public.hr_set_leave_expiry(
  p_company_id uuid, p_defaults jsonb, p_employee_ids uuid[], p_expires_on date)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_n integer := 0; v_type text; v_days numeric; v_c integer;
BEGIN
  IF auth.uid() IS NULL OR NOT public.role_is_hr_or_above(public.get_my_role(p_company_id)) THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  FOR v_type, v_days IN SELECT key, least(greatest(coalesce((value #>> '{}')::numeric, 0), 0), 366) FROM jsonb_each(p_defaults) LOOP
    INSERT INTO public.employee_leave_balances (company_id, employee_id, leave_type, annual_days, used_before, expires_on, year_start, updated_by)
    SELECT p_company_id, e.id, v_type, v_days, 0, p_expires_on, (SELECT y.year_start FROM public._leave_year_for(e.id) y), auth.uid()
      FROM public.employees e
     WHERE e.company_id = p_company_id AND e.is_active
       AND (p_employee_ids IS NULL OR e.id = ANY (p_employee_ids))
    ON CONFLICT (employee_id, leave_type) DO UPDATE SET expires_on = EXCLUDED.expires_on, updated_at = now(), updated_by = auth.uid();
    GET DIAGNOSTICS v_c = ROW_COUNT;
    v_n := v_n + v_c;
  END LOOP;
  RETURN v_n;
END $$;

-- Everything the balances tables need for the current leave year, worked out per employee.
CREATE OR REPLACE FUNCTION public.hr_leave_summary(p_company_id uuid, p_employee_id uuid DEFAULT NULL)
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

-- HR saves leave settings (merged into company_settings.leave_settings), then balances are worked out again.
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

-- Excel import: many balance rows at once. Each row: employee_id, leave_type, annual_days, used_before, expires_on.
CREATE OR REPLACE FUNCTION public.hr_import_leave_balances(p_company_id uuid, p_rows jsonb)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE x jsonb; v_n integer := 0; v_emp uuid;
BEGIN
  IF auth.uid() IS NULL OR NOT public.role_is_hr_or_above(public.get_my_role(p_company_id)) THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  IF jsonb_typeof(p_rows) <> 'array' OR jsonb_array_length(p_rows) > 5000 THEN RAISE EXCEPTION 'Too many rows'; END IF;
  FOR x IN SELECT * FROM jsonb_array_elements(p_rows) LOOP
    v_emp := (x->>'employee_id')::uuid;
    IF NOT EXISTS (SELECT 1 FROM public.employees WHERE id = v_emp AND company_id = p_company_id) THEN
      RAISE EXCEPTION 'Employee % is not in this company', v_emp;
    END IF;
    PERFORM public.hr_save_leave_balance(v_emp, x->>'leave_type', (x->>'annual_days')::numeric,
      coalesce((x->>'used_before')::numeric, 0), nullif(x->>'expires_on', '')::date);
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END $$;

REVOKE EXECUTE ON FUNCTION public.hr_leave_summary(uuid, uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.hr_save_leave_settings(uuid, jsonb) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.hr_import_leave_balances(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hr_leave_summary(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.hr_save_leave_settings(uuid, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.hr_import_leave_balances(uuid, jsonb) TO authenticated;

-- Existing balances belong to the current (calendar) leave year.
UPDATE public.employee_leave_balances b
   SET year_start = (SELECT y.year_start FROM public._leave_year_for(b.employee_id) y)
 WHERE b.year_start IS NULL;
