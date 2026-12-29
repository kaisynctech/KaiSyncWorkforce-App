-- Onboarding checklist, company items (30 Dec 2026). Each company keeps its own list of things HR ticks off for a
-- new person (e.g. safety induction, PPE issued, policies signed). Ticks record who and when; both are audited.
-- The automatic checks (ID, tax number, bank, address, documents, login, ...) are worked out by the app, not stored.
-- Only HR / owner can read or change these. Undo: 20261230100000_onboarding_checklist_UNDO.sql

CREATE TABLE IF NOT EXISTS public.company_onboarding_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  label text NOT NULL CHECK (length(btrim(label)) BETWEEN 2 AND 120),
  sort_order integer NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid
);
CREATE INDEX IF NOT EXISTS company_onboarding_items_company_idx ON public.company_onboarding_items (company_id, sort_order);

CREATE TABLE IF NOT EXISTS public.employee_onboarding_ticks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  item_id uuid NOT NULL REFERENCES public.company_onboarding_items(id) ON DELETE CASCADE,
  note text,
  done_at timestamptz NOT NULL DEFAULT now(),
  done_by uuid,
  done_by_name text,
  UNIQUE (employee_id, item_id)
);
CREATE INDEX IF NOT EXISTS employee_onboarding_ticks_emp_idx ON public.employee_onboarding_ticks (employee_id);

ALTER TABLE public.company_onboarding_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_onboarding_ticks ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS onboarding_items_hr_read ON public.company_onboarding_items;
CREATE POLICY onboarding_items_hr_read ON public.company_onboarding_items FOR SELECT
  USING (company_id = ANY (public.user_company_ids()) AND public.get_my_role(company_id) = ANY (ARRAY['owner', 'hr']));
DROP POLICY IF EXISTS onboarding_ticks_hr_read ON public.employee_onboarding_ticks;
CREATE POLICY onboarding_ticks_hr_read ON public.employee_onboarding_ticks FOR SELECT
  USING (company_id = ANY (public.user_company_ids()) AND public.get_my_role(company_id) = ANY (ARRAY['owner', 'hr']));
REVOKE ALL ON public.company_onboarding_items, public.employee_onboarding_ticks FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.company_onboarding_items, public.employee_onboarding_ticks FROM authenticated;
GRANT SELECT ON public.company_onboarding_items, public.employee_onboarding_ticks TO authenticated;

-- Add or change a company item (p_id NULL = new). Items are switched off, never deleted, so old ticks keep their meaning.
CREATE OR REPLACE FUNCTION public.hr_save_onboarding_item(p_company_id uuid, p_id uuid, p_label text, p_active boolean)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_label text := btrim(coalesce(p_label, '')); v_id uuid; v_old public.company_onboarding_items;
BEGIN
  IF NOT public._payroll_hr_allowed(p_company_id) THEN RAISE EXCEPTION 'NOT_ALLOWED' USING ERRCODE = '42501'; END IF;
  IF length(v_label) < 2 OR length(v_label) > 120 THEN RAISE EXCEPTION 'BAD_LABEL'; END IF;
  IF p_id IS NULL THEN
    IF (SELECT count(*) FROM public.company_onboarding_items WHERE company_id = p_company_id) >= 40 THEN RAISE EXCEPTION 'TOO_MANY'; END IF;
    INSERT INTO public.company_onboarding_items (company_id, label, sort_order, is_active, created_by)
    VALUES (p_company_id, v_label, coalesce((SELECT max(sort_order) + 1 FROM public.company_onboarding_items WHERE company_id = p_company_id), 0), coalesce(p_active, true), auth.uid())
    RETURNING id INTO v_id;
  ELSE
    SELECT * INTO v_old FROM public.company_onboarding_items WHERE id = p_id AND company_id = p_company_id FOR UPDATE;
    IF v_old.id IS NULL THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
    UPDATE public.company_onboarding_items SET label = v_label, is_active = coalesce(p_active, is_active) WHERE id = p_id;
    v_id := p_id;
  END IF;
  PERFORM public.write_audit_event(p_company_id, 'company.onboarding_item.saved', 'company_onboarding_item', v_id::text,
    CASE WHEN v_old.id IS NULL THEN NULL ELSE jsonb_build_object('label', v_old.label, 'is_active', v_old.is_active) END,
    jsonb_build_object('label', v_label, 'is_active', coalesce(p_active, true)), NULL);
  RETURN v_id;
END $$;
REVOKE ALL ON FUNCTION public.hr_save_onboarding_item(uuid, uuid, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hr_save_onboarding_item(uuid, uuid, text, boolean) TO authenticated, service_role;

-- Tick (p_done true) or untick an item for a person.
CREATE OR REPLACE FUNCTION public.hr_set_onboarding_tick(p_employee_id uuid, p_item_id uuid, p_done boolean, p_note text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE e public.employees; i public.company_onboarding_items; v_note text := nullif(left(btrim(coalesce(p_note, '')), 300), '');
BEGIN
  SELECT * INTO e FROM public.employees WHERE id = p_employee_id;
  IF e.id IS NULL OR NOT public._payroll_hr_allowed(e.company_id) THEN RAISE EXCEPTION 'NOT_ALLOWED' USING ERRCODE = '42501'; END IF;
  SELECT * INTO i FROM public.company_onboarding_items WHERE id = p_item_id AND company_id = e.company_id;
  IF i.id IS NULL THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF p_done THEN
    INSERT INTO public.employee_onboarding_ticks (company_id, employee_id, item_id, note, done_by, done_by_name)
    VALUES (e.company_id, e.id, i.id, v_note, auth.uid(), public._actor_name(e.company_id))
    ON CONFLICT (employee_id, item_id) DO UPDATE SET note = EXCLUDED.note;
  ELSE
    DELETE FROM public.employee_onboarding_ticks WHERE employee_id = e.id AND item_id = i.id;
  END IF;
  PERFORM public.write_audit_event(e.company_id, CASE WHEN p_done THEN 'employee.onboarding.ticked' ELSE 'employee.onboarding.unticked' END,
    'employee', e.id::text, NULL, jsonb_build_object('item', i.label, 'done', p_done), jsonb_build_object('note', v_note));
END $$;
REVOKE ALL ON FUNCTION public.hr_set_onboarding_tick(uuid, uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hr_set_onboarding_tick(uuid, uuid, boolean, text) TO authenticated, service_role;
