-- UNDO for 20261231190000_leave_parental_liability.sql: the two functions back exactly as they were; the new liability function removed.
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
    ('family responsibility', 'family_responsibility_days', 3), ('maternity leave', 'maternity_leave_days', 60),
    ('paternity leave', 'paternity_leave_days', 10), ('study leave', 'study_leave_days', 5),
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
    SELECT n, o FROM (VALUES ('Annual Leave', 1), ('Sick Leave', 2), ('Family Responsibility', 3), ('Maternity Leave', 4), ('Paternity Leave', 5), ('Study Leave', 6)) v(n, o)
    UNION ALL
    SELECT c->>'name', 100 FROM ls, jsonb_array_elements(CASE WHEN jsonb_typeof(s->'custom_leave_types') = 'array' THEN s->'custom_leave_types' ELSE '[]'::jsonb END) c
  )
  SELECT t.n FROM t WHERE t.n IS NOT NULL AND lower(t.n) NOT IN (SELECT n FROM off) ORDER BY t.o, t.n
$function$
;

DROP FUNCTION IF EXISTS public.hr_leave_liability(uuid, date);
