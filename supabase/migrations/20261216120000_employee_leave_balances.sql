-- Leave balances per employee and leave type, set by HR.
-- Annual = days this person gets; Used = days taken before (typed by HR) + leave approved in KaiSync this year;
-- Remaining = Annual - Used. Expires = when these days expire.
-- employees.paid_leave_balance / sick_leave_balance / paid_leave_expires_on are kept in step for the payslip.

-- The earlier "days left" approach (20261216090000) is replaced by this table.
DROP TRIGGER IF EXISTS trg_leave_request_moves_balance ON public.leave_requests;
DROP FUNCTION IF EXISTS public._leave_request_moves_balance();
DROP FUNCTION IF EXISTS public.hr_set_employee_leave_left(uuid, text, numeric, date);

CREATE TABLE IF NOT EXISTS public.employee_leave_balances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  leave_type text NOT NULL,
  annual_days numeric NOT NULL CHECK (annual_days >= 0 AND annual_days <= 366),
  used_before numeric NOT NULL DEFAULT 0 CHECK (used_before >= 0 AND used_before <= 366),
  expires_on date,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  UNIQUE (employee_id, leave_type)
);
CREATE INDEX IF NOT EXISTS employee_leave_balances_company_idx ON public.employee_leave_balances(company_id);
ALTER TABLE public.employee_leave_balances ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS employee_leave_balances_hr_read ON public.employee_leave_balances;
CREATE POLICY employee_leave_balances_hr_read ON public.employee_leave_balances FOR SELECT TO authenticated
  USING (company_id = ANY (public.user_company_ids()) AND public.role_is_hr_or_above(public.get_my_role(company_id)));
REVOKE ALL ON public.employee_leave_balances FROM anon, authenticated;
GRANT SELECT ON public.employee_leave_balances TO authenticated;

-- Approved days of one leave type this year.
CREATE OR REPLACE FUNCTION public._leave_approved_days(p_employee_id uuid, p_leave_type text)
RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT coalesce(sum(total_days), 0)::numeric FROM public.leave_requests
   WHERE employee_id = p_employee_id AND status = 'approved'
     AND lower(trim(leave_type)) = lower(trim(p_leave_type))
     AND extract(year FROM start_date) = extract(year FROM current_date)
$$;
REVOKE EXECUTE ON FUNCTION public._leave_approved_days(uuid, text) FROM PUBLIC, anon, authenticated;

-- Keep the payslip columns in step with the balances table.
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
REVOKE EXECUTE ON FUNCTION public._sync_employee_leave_columns(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public._leave_balance_changed()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN PERFORM public._sync_employee_leave_columns(OLD.employee_id); END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') AND (TG_OP = 'INSERT' OR NEW.employee_id IS DISTINCT FROM OLD.employee_id) THEN
    PERFORM public._sync_employee_leave_columns(NEW.employee_id);
  END IF;
  RETURN NULL;
END $$;
REVOKE EXECUTE ON FUNCTION public._leave_balance_changed() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_leave_balances_sync ON public.employee_leave_balances;
CREATE TRIGGER trg_leave_balances_sync AFTER INSERT OR UPDATE OR DELETE ON public.employee_leave_balances
  FOR EACH ROW EXECUTE FUNCTION public._leave_balance_changed();
DROP TRIGGER IF EXISTS trg_leave_requests_sync_balances ON public.leave_requests;
CREATE TRIGGER trg_leave_requests_sync_balances
  AFTER INSERT OR UPDATE OF status, total_days, leave_type, start_date, employee_id OR DELETE ON public.leave_requests
  FOR EACH ROW EXECUTE FUNCTION public._leave_balance_changed();

-- HR saves one balance row (Annual, Used before, Expires).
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

-- Payslip box: HR types Remaining; KaiSync works out Used before (raising Annual if needed).
CREATE OR REPLACE FUNCTION public.hr_set_leave_remaining(
  p_employee_id uuid, p_leave_type text, p_remaining numeric, p_default_annual numeric, p_expires_on date)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_company uuid; v_annual numeric; v_approved numeric; v_used numeric;
BEGIN
  SELECT company_id INTO v_company FROM public.employees WHERE id = p_employee_id;
  IF v_company IS NULL THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF auth.uid() IS NULL OR NOT public.role_is_hr_or_above(public.get_my_role(v_company)) THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  IF p_remaining IS NULL THEN
    DELETE FROM public.employee_leave_balances WHERE employee_id = p_employee_id AND leave_type = trim(p_leave_type);
    RETURN;
  END IF;
  IF p_remaining < 0 OR p_remaining > 366 THEN RAISE EXCEPTION 'Remaining days must be between 0 and 366'; END IF;
  SELECT annual_days INTO v_annual FROM public.employee_leave_balances WHERE employee_id = p_employee_id AND leave_type = trim(p_leave_type);
  v_annual := coalesce(v_annual, p_default_annual, 0);
  v_approved := public._leave_approved_days(p_employee_id, p_leave_type);
  v_used := v_annual - v_approved - p_remaining;
  IF v_used < 0 THEN v_annual := p_remaining + v_approved; v_used := 0; END IF;
  PERFORM public.hr_save_leave_balance(p_employee_id, p_leave_type, least(v_annual, 366), v_used, p_expires_on);
END $$;

-- "Set expiry date" for many employees and leave types at once.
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

REVOKE EXECUTE ON FUNCTION public.hr_save_leave_balance(uuid, text, numeric, numeric, date) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.hr_set_leave_remaining(uuid, text, numeric, numeric, date) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.hr_set_leave_expiry(uuid, jsonb, uuid[], date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hr_save_leave_balance(uuid, text, numeric, numeric, date) TO authenticated;
GRANT EXECUTE ON FUNCTION public.hr_set_leave_remaining(uuid, text, numeric, numeric, date) TO authenticated;
GRANT EXECUTE ON FUNCTION public.hr_set_leave_expiry(uuid, jsonb, uuid[], date) TO authenticated;

-- Move balances already typed on payslips into the table (Remaining stays the same).
WITH typed AS (
  SELECT e.id, e.company_id, t.leave_type, t.typed, e.paid_leave_expires_on AS exp,
         coalesce(CASE WHEN (cs.leave_settings ->> t.key) ~ '^[0-9]+(\.[0-9]+)?$' THEN (cs.leave_settings ->> t.key)::numeric END, t.dflt) AS annual,
         public._leave_approved_days(e.id, t.leave_type) AS approved
    FROM public.employees e
    LEFT JOIN public.company_settings cs ON cs.company_id = e.company_id
    CROSS JOIN LATERAL (VALUES ('Annual Leave', 'annual_leave_days', 15::numeric, e.paid_leave_balance),
                               ('Sick Leave', 'sick_leave_days', 10::numeric, e.sick_leave_balance)) AS t(leave_type, key, dflt, typed)
   WHERE t.typed IS NOT NULL
)
INSERT INTO public.employee_leave_balances (company_id, employee_id, leave_type, annual_days, used_before, expires_on)
SELECT company_id, id, leave_type,
       least(CASE WHEN annual - approved - typed < 0 THEN typed + approved ELSE annual END, 366),
       CASE WHEN annual - approved - typed < 0 THEN 0 ELSE least(annual - approved - typed, 366) END,
       CASE WHEN leave_type = 'Annual Leave' THEN exp END
  FROM typed
ON CONFLICT (employee_id, leave_type) DO NOTHING;
