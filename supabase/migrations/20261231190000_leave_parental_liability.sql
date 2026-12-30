-- Leave (31 Dec 2026).
-- 1. Parental leave replaces maternity and paternity leave (Constitutional Court, Van Wyk [2025] ZACC 20, 3 Oct 2025):
--    the parents share 4 months and 10 days (130 calendar days). Maternity and Paternity can no longer be applied for;
--    no company has ever used them. Old names still find their days.
-- 2. hr_leave_liability: annual leave owed to each active employee on a day (same rule as final pay, hr_annual_leave_owed).
CREATE OR REPLACE FUNCTION public._leave_default_days(p_company_id uuid, p_leave_type text)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE ls jsonb; v_key text; v_dflt numeric; v_val text; c jsonb;
BEGIN
  SELECT coalesce(leave_settings, '{}'::jsonb) INTO ls FROM public.company_settings WHERE company_id = p_company_id;
  ls := coalesce(ls, '{}'::jsonb);
  SELECT k, d INTO v_key, v_dflt FROM (VALUES
    ('annual leave', 'annual_leave_days', 15), ('sick leave', 'sick_leave_days', 30),
    ('family responsibility', 'family_responsibility_days', 3),
    -- Parental leave (31 Dec 2026, Van Wyk [2025] ZACC 20): 4 months and 10 days shared by the parents, in calendar days.
    ('parental leave', 'parental_leave_days', 130),
    -- Old types, kept so any old request still finds its days. They can no longer be applied for.
    ('maternity leave', 'maternity_leave_days', 60), ('paternity leave', 'paternity_leave_days', 10), ('study leave', 'study_leave_days', 5),
    ('unpaid leave', 'unpaid_leave_days', 365)) AS t(n, k, d)
   WHERE t.n = lower(trim(p_leave_type));
  IF v_key IS NOT NULL THEN
    v_val := ls->>v_key;
    RETURN CASE WHEN v_val ~ '^\d+(\.\d+)?$' THEN v_val::numeric ELSE v_dflt END;
  END IF;
  FOR c IN SELECT * FROM jsonb_array_elements(CASE WHEN jsonb_typeof(ls->'custom_leave_types') = 'array' THEN ls->'custom_leave_types' ELSE '[]'::jsonb END) LOOP
    IF lower(trim(c->>'name')) = lower(trim(p_leave_type)) AND (c->>'days') ~ '^\d+(\.\d+)?$' THEN RETURN (c->>'days')::numeric; END IF;
  END LOOP;
  RETURN 0;
END $function$
;
CREATE OR REPLACE FUNCTION public._leave_types_on(p_company_id uuid)
 RETURNS SETOF text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH ls AS (SELECT coalesce((SELECT leave_settings FROM public.company_settings WHERE company_id = p_company_id), '{}'::jsonb) AS s),
  off AS (SELECT lower(x) AS n FROM ls, jsonb_array_elements_text(CASE WHEN jsonb_typeof(s->'disabled_leave_types') = 'array' THEN s->'disabled_leave_types' ELSE '[]'::jsonb END) x),
  t AS (
    SELECT n, o FROM (VALUES ('Annual Leave', 1), ('Sick Leave', 2), ('Family Responsibility', 3), ('Parental Leave', 4), ('Study Leave', 6)) v(n, o)
    UNION ALL
    SELECT c->>'name', 100 FROM ls, jsonb_array_elements(CASE WHEN jsonb_typeof(s->'custom_leave_types') = 'array' THEN s->'custom_leave_types' ELSE '[]'::jsonb END) c
  )
  SELECT t.n FROM t WHERE t.n IS NOT NULL AND lower(t.n) NOT IN (SELECT n FROM off) ORDER BY t.o, t.n
$function$
;

CREATE OR REPLACE FUNCTION public.hr_leave_liability(p_company_id uuid, p_as_at date)
 RETURNS TABLE(employee_id uuid, owed jsonb)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT public._payroll_hr_allowed(p_company_id) THEN RAISE EXCEPTION 'NOT_ALLOWED' USING ERRCODE = '42501'; END IF;
  IF p_as_at IS NULL THEN RAISE EXCEPTION 'BAD_DATE'; END IF;
  RETURN QUERY
    SELECT e.id, public.hr_annual_leave_owed(e.id, p_as_at)
      FROM public.employees e
     WHERE e.company_id = p_company_id
       AND lower(coalesce(e.worker_type, 'employee')) NOT IN ('contractor', 'subcontractor')
       AND coalesce(e.employment_date, p_as_at) <= p_as_at
       AND (e.termination_date IS NULL OR e.termination_date >= p_as_at)
       AND (e.is_active OR e.termination_date IS NOT NULL)
     ORDER BY e.surname, e.name;
END $function$
;
REVOKE ALL ON FUNCTION public.hr_leave_liability(uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hr_leave_liability(uuid, date) TO authenticated;
