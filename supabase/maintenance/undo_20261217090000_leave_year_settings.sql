-- UNDO for 20261217090000_leave_year_settings: back to calendar-year leave balances (Leave balances stay).
-- Leave settings already saved in company_settings.leave_settings are left in place but no longer used.
BEGIN;
DROP FUNCTION IF EXISTS public.hr_import_leave_balances(uuid, jsonb);
DROP FUNCTION IF EXISTS public.hr_save_leave_settings(uuid, jsonb);
DROP FUNCTION IF EXISTS public.hr_leave_summary(uuid, uuid);
CREATE OR REPLACE FUNCTION public._leave_approved_days(p_employee_id uuid, p_leave_type text)
RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT coalesce(sum(total_days), 0)::numeric FROM public.leave_requests
   WHERE employee_id = p_employee_id AND status = 'approved'
     AND lower(trim(leave_type)) = lower(trim(p_leave_type))
     AND extract(year FROM start_date) = extract(year FROM current_date)
$$;

CREATE OR REPLACE FUNCTION public._sync_employee_leave_columns(p_employee_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE a public.employee_leave_balances; s public.employee_leave_balances;
BEGIN
  SELECT * INTO a FROM public.employee_leave_balances WHERE employee_id = p_employee_id AND lower(leave_type) = 'annual leave';
  SELECT * INTO s FROM public.employee_leave_balances WHERE employee_id = p_employee_id AND lower(leave_type) = 'sick leave';
  UPDATE public.employees SET
    paid_leave_balance = CASE WHEN a.id IS NULL THEN NULL ELSE round(a.annual_days - a.used_before - public._leave_approved_days(p_employee_id, 'Annual Leave'), 2) END,
    paid_leave_expires_on = a.expires_on,
    sick_leave_balance = CASE WHEN s.id IS NULL THEN NULL ELSE round(s.annual_days - s.used_before - public._leave_approved_days(p_employee_id, 'Sick Leave'), 2) END
  WHERE id = p_employee_id;
END $$;

CREATE OR REPLACE FUNCTION public.hr_save_leave_balance(
  p_employee_id uuid, p_leave_type text, p_annual_days numeric, p_used_before numeric, p_expires_on date)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_company uuid;
BEGIN
  SELECT company_id INTO v_company FROM public.employees WHERE id = p_employee_id;
  IF v_company IS NULL THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF auth.uid() IS NULL OR NOT public.role_is_hr_or_above(public.get_my_role(v_company)) THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  IF coalesce(trim(p_leave_type), '') = '' THEN RAISE EXCEPTION 'Leave type is required'; END IF;
  IF p_annual_days IS NULL OR p_annual_days < 0 OR p_annual_days > 366 THEN RAISE EXCEPTION 'Annual days must be between 0 and 366'; END IF;
  IF coalesce(p_used_before, 0) < 0 OR coalesce(p_used_before, 0) > 366 THEN RAISE EXCEPTION 'Used days must be between 0 and 366'; END IF;
  INSERT INTO public.employee_leave_balances AS b (company_id, employee_id, leave_type, annual_days, used_before, expires_on, updated_by)
  VALUES (v_company, p_employee_id, trim(p_leave_type), round(p_annual_days, 2), round(coalesce(p_used_before, 0), 2), p_expires_on, auth.uid())
  ON CONFLICT (employee_id, leave_type) DO UPDATE
    SET annual_days = EXCLUDED.annual_days, used_before = EXCLUDED.used_before, expires_on = EXCLUDED.expires_on,
        updated_at = now(), updated_by = auth.uid();
END $$;

CREATE OR REPLACE FUNCTION public.hr_set_leave_expiry(
  p_company_id uuid, p_defaults jsonb, p_employee_ids uuid[], p_expires_on date)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_n integer := 0; v_type text; v_days numeric; v_c integer;
BEGIN
  IF auth.uid() IS NULL OR NOT public.role_is_hr_or_above(public.get_my_role(p_company_id)) THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  -- p_defaults: {"Annual Leave": 15, ...} — the leave types to set, with the company's days for people without a row yet.
  FOR v_type, v_days IN SELECT key, least(greatest(coalesce((value #>> '{}')::numeric, 0), 0), 366) FROM jsonb_each(p_defaults) LOOP
    INSERT INTO public.employee_leave_balances (company_id, employee_id, leave_type, annual_days, used_before, expires_on, updated_by)
    SELECT p_company_id, e.id, v_type, v_days, 0, p_expires_on, auth.uid()
      FROM public.employees e
     WHERE e.company_id = p_company_id AND e.is_active
       AND (p_employee_ids IS NULL OR e.id = ANY (p_employee_ids))
    ON CONFLICT (employee_id, leave_type) DO UPDATE SET expires_on = EXCLUDED.expires_on, updated_at = now(), updated_by = auth.uid();
    GET DIAGNOSTICS v_c = ROW_COUNT;
    v_n := v_n + v_c;
  END LOOP;
  RETURN v_n;
END $$;

DROP FUNCTION IF EXISTS public._leave_year_for(uuid, date);
ALTER TABLE public.employee_leave_balances DROP COLUMN IF EXISTS year_start;
DO $$ DECLARE r record; BEGIN
  FOR r IN SELECT DISTINCT employee_id FROM public.employee_leave_balances LOOP PERFORM public._sync_employee_leave_columns(r.employee_id); END LOOP;
END $$;
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261217090000';
COMMIT;
