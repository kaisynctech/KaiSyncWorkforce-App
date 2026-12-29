-- Salary history (29 Dec 2026). Every change to a person's pay rates is recorded with an effective date and who made it.
-- * A trigger on employees writes the history, whatever screen or import changed the rates (one row per real change).
-- * New people get a "start" row (effective from their employment date).
-- * Everyone who exists now gets one "baseline" row: their pay on the day history started. Earlier changes were never recorded.
-- * HR / owner can correct the effective date and the note of a row (audited). Rows can't be added by hand or deleted.
-- Undo: 20261229200000_employee_salary_history_UNDO.sql

ALTER TABLE public.employee_salary_history
  ADD COLUMN IF NOT EXISTS pay_by_hour boolean,
  ADD COLUMN IF NOT EXISTS pay_basis text,
  ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'change',
  ADD COLUMN IF NOT EXISTS changed_by uuid,
  ADD COLUMN IF NOT EXISTS changed_by_name text,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz,
  ADD COLUMN IF NOT EXISTS updated_by uuid;
ALTER TABLE public.employee_salary_history DROP CONSTRAINT IF EXISTS employee_salary_history_kind_check;
ALTER TABLE public.employee_salary_history ADD CONSTRAINT employee_salary_history_kind_check CHECK (kind IN ('baseline', 'start', 'change'));

-- Only the trigger writes history: no direct inserts, updates or deletes from the app.
DROP POLICY IF EXISTS salary_history_insert ON public.employee_salary_history;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.employee_salary_history FROM anon, authenticated;
REVOKE SELECT ON public.employee_salary_history FROM anon;

CREATE OR REPLACE FUNCTION public.trg_fn_employee_salary_history()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_name text; v_today date := (now() AT TIME ZONE 'Africa/Johannesburg')::date;
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.monthly_salary IS NOT DISTINCT FROM OLD.monthly_salary AND NEW.hourly_rate IS NOT DISTINCT FROM OLD.hourly_rate
     AND NEW.daily_rate IS NOT DISTINCT FROM OLD.daily_rate AND NEW.pay_by_hour IS NOT DISTINCT FROM OLD.pay_by_hour
     AND NEW.pay_basis IS NOT DISTINCT FROM OLD.pay_basis THEN
    RETURN NULL;
  END IF;
  IF auth.uid() IS NOT NULL THEN
    SELECT nullif(btrim(coalesce(e.name, '') || ' ' || coalesce(e.surname, '')), '') INTO v_name
      FROM public.employees e WHERE e.user_id = auth.uid() AND e.company_id = NEW.company_id LIMIT 1;
    IF v_name IS NULL THEN v_name := initcap(public.get_my_role(NEW.company_id)); END IF;
  END IF;
  INSERT INTO public.employee_salary_history (employee_id, company_id, effective_date, monthly_salary, hourly_rate, daily_rate, pay_by_hour, pay_basis, kind, changed_by, changed_by_name)
  VALUES (NEW.id, NEW.company_id,
          CASE WHEN TG_OP = 'INSERT' THEN coalesce(NEW.employment_date, v_today) ELSE v_today END,
          coalesce(NEW.monthly_salary, 0), coalesce(NEW.hourly_rate, 0), coalesce(NEW.daily_rate, 0), NEW.pay_by_hour, NEW.pay_basis,
          CASE WHEN TG_OP = 'INSERT' THEN 'start' ELSE 'change' END, auth.uid(), v_name);
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.trg_fn_employee_salary_history() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_employee_salary_history ON public.employees;
CREATE TRIGGER trg_employee_salary_history
  AFTER INSERT OR UPDATE OF monthly_salary, hourly_rate, daily_rate, pay_by_hour, pay_basis ON public.employees
  FOR EACH ROW EXECUTE FUNCTION public.trg_fn_employee_salary_history();

-- Baseline: everyone's pay today (once).
INSERT INTO public.employee_salary_history (employee_id, company_id, effective_date, monthly_salary, hourly_rate, daily_rate, pay_by_hour, pay_basis, kind, note)
SELECT e.id, e.company_id, (now() AT TIME ZONE 'Africa/Johannesburg')::date, coalesce(e.monthly_salary, 0), coalesce(e.hourly_rate, 0), coalesce(e.daily_rate, 0), e.pay_by_hour, e.pay_basis,
       'baseline', 'Pay when salary history started. Earlier changes were not recorded.'
  FROM public.employees e
 WHERE NOT EXISTS (SELECT 1 FROM public.employee_salary_history h WHERE h.employee_id = e.id);

-- HR / owner: correct a row's effective date and note (e.g. the increase was from 1 March). Audited.
CREATE OR REPLACE FUNCTION public.hr_update_salary_history(p_id uuid, p_effective_date date, p_note text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v public.employee_salary_history; v_note text := nullif(left(btrim(coalesce(p_note, '')), 300), '');
BEGIN
  SELECT * INTO v FROM public.employee_salary_history WHERE id = p_id FOR UPDATE;
  IF v.id IS NULL OR NOT public._payroll_hr_allowed(v.company_id) THEN RAISE EXCEPTION 'NOT_ALLOWED' USING ERRCODE = '42501'; END IF;
  IF p_effective_date IS NULL OR p_effective_date < DATE '2000-01-01' OR p_effective_date > (now() AT TIME ZONE 'Africa/Johannesburg')::date + 366 THEN RAISE EXCEPTION 'BAD_DATE'; END IF;
  IF v.kind = 'baseline' AND p_effective_date <> v.effective_date THEN RAISE EXCEPTION 'BASELINE_DATE'; END IF;
  UPDATE public.employee_salary_history SET effective_date = p_effective_date, note = v_note, updated_at = now(), updated_by = auth.uid() WHERE id = p_id;
  PERFORM public.write_audit_event(v.company_id, 'employee.salary_history.updated', 'employee_salary_history', v.id::text,
    jsonb_build_object('effective_date', v.effective_date, 'note', v.note), jsonb_build_object('effective_date', p_effective_date, 'note', v_note),
    jsonb_build_object('employee_id', v.employee_id));
END $$;
REVOKE ALL ON FUNCTION public.hr_update_salary_history(uuid, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hr_update_salary_history(uuid, date, text) TO authenticated, service_role;
