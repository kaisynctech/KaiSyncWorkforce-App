-- Transfers / job changes (30 Dec 2026). Every change of branch, department, manager or position is recorded with
-- the old and new value, who made it, and the date it counts from (HR can correct the date and add a note).
-- A trigger on employees writes it, whatever screen or import made the change. Only HR / owner can read it.
-- Undo: 20261230090000_employee_job_changes_UNDO.sql

CREATE TABLE IF NOT EXISTS public.employee_job_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  effective_date date NOT NULL,
  changes jsonb NOT NULL,           -- {"branch": {"from": "Cape Town", "to": "Durban"}, "manager": {...}, ...}
  note text,
  changed_by uuid,
  changed_by_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz,
  updated_by uuid
);
CREATE INDEX IF NOT EXISTS employee_job_changes_emp_idx ON public.employee_job_changes (employee_id, created_at DESC);
ALTER TABLE public.employee_job_changes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS job_changes_hr_read ON public.employee_job_changes;
CREATE POLICY job_changes_hr_read ON public.employee_job_changes FOR SELECT
  USING (company_id = ANY (public.user_company_ids()) AND public.get_my_role(company_id) = ANY (ARRAY['owner', 'hr']));
REVOKE ALL ON public.employee_job_changes FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.employee_job_changes FROM authenticated;
GRANT SELECT ON public.employee_job_changes TO authenticated;

CREATE OR REPLACE FUNCTION public.trg_fn_employee_job_changes()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v jsonb := '{}'::jsonb; a text; b text;
BEGIN
  IF NEW.branch_id IS DISTINCT FROM OLD.branch_id THEN
    SELECT name INTO a FROM public.branches WHERE id = OLD.branch_id;
    SELECT name INTO b FROM public.branches WHERE id = NEW.branch_id;
    v := v || jsonb_build_object('branch', jsonb_build_object('from', coalesce(a, OLD.branch), 'to', coalesce(b, NEW.branch)));
  END IF;
  IF nullif(btrim(coalesce(NEW.department, '')), '') IS DISTINCT FROM nullif(btrim(coalesce(OLD.department, '')), '') THEN
    v := v || jsonb_build_object('department', jsonb_build_object('from', nullif(btrim(coalesce(OLD.department, '')), ''), 'to', nullif(btrim(coalesce(NEW.department, '')), '')));
  END IF;
  IF nullif(btrim(coalesce(NEW.position, '')), '') IS DISTINCT FROM nullif(btrim(coalesce(OLD.position, '')), '') THEN
    v := v || jsonb_build_object('position', jsonb_build_object('from', nullif(btrim(coalesce(OLD.position, '')), ''), 'to', nullif(btrim(coalesce(NEW.position, '')), '')));
  END IF;
  IF NEW.manager_id IS DISTINCT FROM OLD.manager_id THEN
    SELECT nullif(btrim(coalesce(name, '') || ' ' || coalesce(surname, '')), '') INTO a FROM public.employees WHERE id = OLD.manager_id;
    SELECT nullif(btrim(coalesce(name, '') || ' ' || coalesce(surname, '')), '') INTO b FROM public.employees WHERE id = NEW.manager_id;
    v := v || jsonb_build_object('manager', jsonb_build_object('from', a, 'to', b));
  END IF;
  IF v = '{}'::jsonb THEN RETURN NULL; END IF;
  INSERT INTO public.employee_job_changes (company_id, employee_id, effective_date, changes, changed_by, changed_by_name)
  VALUES (NEW.company_id, NEW.id, (now() AT TIME ZONE 'Africa/Johannesburg')::date, v, auth.uid(), public._actor_name(NEW.company_id));
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.trg_fn_employee_job_changes() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_employee_job_changes ON public.employees;
CREATE TRIGGER trg_employee_job_changes
  AFTER UPDATE OF branch_id, department, position, manager_id ON public.employees
  FOR EACH ROW EXECUTE FUNCTION public.trg_fn_employee_job_changes();

-- HR / owner: set the date a move counts from, and a note. Audited.
CREATE OR REPLACE FUNCTION public.hr_update_job_change(p_id uuid, p_effective_date date, p_note text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v public.employee_job_changes; v_note text := nullif(left(btrim(coalesce(p_note, '')), 300), '');
BEGIN
  SELECT * INTO v FROM public.employee_job_changes WHERE id = p_id FOR UPDATE;
  IF v.id IS NULL OR NOT public._payroll_hr_allowed(v.company_id) THEN RAISE EXCEPTION 'NOT_ALLOWED' USING ERRCODE = '42501'; END IF;
  IF p_effective_date IS NULL OR p_effective_date < DATE '2000-01-01' OR p_effective_date > (now() AT TIME ZONE 'Africa/Johannesburg')::date + 366 THEN RAISE EXCEPTION 'BAD_DATE'; END IF;
  UPDATE public.employee_job_changes SET effective_date = p_effective_date, note = v_note, updated_at = now(), updated_by = auth.uid() WHERE id = p_id;
  PERFORM public.write_audit_event(v.company_id, 'employee.job_change.updated', 'employee_job_change', v.id::text,
    jsonb_build_object('effective_date', v.effective_date, 'note', v.note), jsonb_build_object('effective_date', p_effective_date, 'note', v_note),
    jsonb_build_object('employee_id', v.employee_id));
END $$;
REVOKE ALL ON FUNCTION public.hr_update_job_change(uuid, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hr_update_job_change(uuid, date, text) TO authenticated, service_role;
