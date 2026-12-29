-- Payroll › SARS › Before KaiSync (29 Dec 2026): figures from a company's previous payroll for the months before
-- KaiSync, so the IRP5 / IT3(a) certificates and the EMP501 cover the whole tax year. Built for every company:
-- imported from any Excel / CSV layout, the SARS e@syFile file or (checked by HR) a PDF.
-- 1. payroll_opening_imports  — one row per import (file, who, when; removed imports are kept, marked removed).
-- 2. payroll_opening_people   — per person per import: months covered, interim certificate number, how matched.
-- 3. payroll_opening_amounts  — per person per SARS source code (3601, 3605, 4102, 4141, …): the amount.
-- 4. payroll_opening_emp201   — the monthly EMP201 figures (PAYE, SDL, UIF, ETI, paid) for months before KaiSync.
-- HR (or above) can read; changes only through the functions below, which check everything and are audited.
-- At most one active import per company, tax year and kind; a new one replaces the old only when asked to.
-- Undo: maintenance/20261229150000_payroll_opening_imports_UNDO.sql

CREATE TABLE IF NOT EXISTS public.payroll_opening_imports (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id     uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  tax_year       integer NOT NULL CHECK (tax_year BETWEEN 2020 AND 2100),
  kind           text NOT NULL CHECK (kind IN ('certificates', 'emp201')),
  source         text NOT NULL CHECK (source IN ('excel', 'csv', 'template', 'easyfile', 'pdf')),
  file_name      text NOT NULL DEFAULT '' CHECK (length(file_name) <= 200),
  row_count      integer NOT NULL DEFAULT 0,
  total_amount   numeric(16,2) NOT NULL DEFAULT 0,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  removed_at     timestamptz,
  removed_by     uuid,
  removed_reason text
);
CREATE UNIQUE INDEX IF NOT EXISTS payroll_opening_imports_one_active
  ON public.payroll_opening_imports (company_id, tax_year, kind) WHERE removed_at IS NULL;

CREATE TABLE IF NOT EXISTS public.payroll_opening_people (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  import_id           uuid NOT NULL REFERENCES public.payroll_opening_imports(id) ON DELETE CASCADE,
  company_id          uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  tax_year            integer NOT NULL,
  employee_id         uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  period_from         date NOT NULL,
  period_to           date NOT NULL,
  interim_certificate text CHECK (interim_certificate IS NULL OR interim_certificate ~ '^[A-Z0-9]{30}$'),
  source_name         text NOT NULL DEFAULT '' CHECK (length(source_name) <= 200),
  matched_by          text NOT NULL CHECK (matched_by IN ('id_number', 'tax_number', 'employee_number', 'name', 'manual')),
  CONSTRAINT payroll_opening_people_period CHECK (period_to >= period_from),
  CONSTRAINT payroll_opening_people_once UNIQUE (import_id, employee_id)
);

CREATE TABLE IF NOT EXISTS public.payroll_opening_amounts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  person_id   uuid NOT NULL REFERENCES public.payroll_opening_people(id) ON DELETE CASCADE,
  import_id   uuid NOT NULL REFERENCES public.payroll_opening_imports(id) ON DELETE CASCADE,
  company_id  uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  tax_year    integer NOT NULL,
  code        text NOT NULL CHECK (code ~ '^\d{4}$'),
  amount      numeric(14,2) NOT NULL CHECK (amount >= 0),
  CONSTRAINT payroll_opening_amounts_once UNIQUE (person_id, code)
);

CREATE TABLE IF NOT EXISTS public.payroll_opening_emp201 (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  import_id   uuid NOT NULL REFERENCES public.payroll_opening_imports(id) ON DELETE CASCADE,
  company_id  uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  tax_year    integer NOT NULL,
  month       date NOT NULL CHECK (extract(day FROM month) = 1),
  paye        numeric(14,2) NOT NULL DEFAULT 0 CHECK (paye >= 0),
  sdl         numeric(14,2) NOT NULL DEFAULT 0 CHECK (sdl >= 0),
  uif         numeric(14,2) NOT NULL DEFAULT 0 CHECK (uif >= 0),
  eti         numeric(14,2) NOT NULL DEFAULT 0 CHECK (eti >= 0),
  paid_amount numeric(14,2) CHECK (paid_amount IS NULL OR paid_amount >= 0),
  paid_on     date,
  prn         text CHECK (prn IS NULL OR length(btrim(prn)) BETWEEN 5 AND 40),
  CONSTRAINT payroll_opening_emp201_once UNIQUE (import_id, month)
);

CREATE INDEX IF NOT EXISTS payroll_opening_people_company ON public.payroll_opening_people (company_id, tax_year);
CREATE INDEX IF NOT EXISTS payroll_opening_amounts_company ON public.payroll_opening_amounts (company_id, tax_year);
CREATE INDEX IF NOT EXISTS payroll_opening_emp201_company ON public.payroll_opening_emp201 (company_id, tax_year);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['payroll_opening_imports', 'payroll_opening_people', 'payroll_opening_amounts', 'payroll_opening_emp201'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_hr_read', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (company_id = ANY (public.user_company_ids()) AND public.role_is_hr_or_above(public.get_my_role(company_id)))', t || '_hr_read', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon, authenticated', t);
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated', t);
  END LOOP;
END $$;

-- Tax year 2027 = 1 March 2026 to 28 February 2027.
CREATE OR REPLACE FUNCTION public._sars_tax_year_bounds(p_tax_year integer, OUT y_start date, OUT y_end date)
LANGUAGE sql IMMUTABLE AS $$ SELECT make_date(p_tax_year - 1, 3, 1), make_date(p_tax_year, 3, 1) - 1 $$;

-- Starts an import: checks access, replaces the active one only when asked (audited).
CREATE OR REPLACE FUNCTION public._payroll_opening_start(
  p_company_id uuid, p_tax_year integer, p_kind text, p_source text, p_file_name text, p_replace boolean)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_old public.payroll_opening_imports; v_id uuid;
BEGIN
  IF NOT public._payroll_hr_allowed(p_company_id) THEN RAISE EXCEPTION 'NOT_ALLOWED' USING ERRCODE = '42501'; END IF;
  IF p_tax_year IS NULL OR p_tax_year NOT BETWEEN 2020 AND 2100 THEN RAISE EXCEPTION 'BAD_TAX_YEAR'; END IF;
  SELECT * INTO v_old FROM public.payroll_opening_imports
   WHERE company_id = p_company_id AND tax_year = p_tax_year AND kind = p_kind AND removed_at IS NULL FOR UPDATE;
  IF v_old.id IS NOT NULL THEN
    IF NOT coalesce(p_replace, false) THEN RAISE EXCEPTION 'IMPORT_EXISTS'; END IF;
    UPDATE public.payroll_opening_imports SET removed_at = now(), removed_by = auth.uid(), removed_reason = 'Replaced by a new import'
     WHERE id = v_old.id;
    IF auth.uid() IS NOT NULL THEN PERFORM public.write_audit_event(p_company_id, 'payroll.opening.removed', 'payroll_opening_import',
      v_old.id::text, to_jsonb(v_old), NULL, jsonb_build_object('reason', 'Replaced by a new import')); END IF;
  END IF;
  INSERT INTO public.payroll_opening_imports (company_id, tax_year, kind, source, file_name, created_by)
  VALUES (p_company_id, p_tax_year, p_kind, p_source, left(coalesce(btrim(p_file_name), ''), 200), auth.uid())
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;
REVOKE ALL ON FUNCTION public._payroll_opening_start(uuid, integer, text, text, text, boolean) FROM PUBLIC, anon, authenticated;

-- People and their amounts per SARS code. p_people: [{employee_id, period_from, period_to, interim_certificate,
-- source_name, matched_by, codes: {"3601": 12345.67, "4102": 1234.5}}]. Zero amounts are left out.
CREATE OR REPLACE FUNCTION public.hr_import_opening_certificates(
  p_company_id uuid, p_tax_year integer, p_source text, p_file_name text, p_people jsonb, p_replace boolean DEFAULT false)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_import uuid; v_start date; v_end date; p jsonb; v_person uuid; v_emp uuid; k text; v text;
  v_from date; v_to date; v_cert text; v_amount numeric; v_count int := 0; v_total numeric := 0; v_codenum int;
BEGIN
  IF p_source NOT IN ('excel', 'csv', 'template', 'easyfile', 'pdf') THEN RAISE EXCEPTION 'BAD_SOURCE'; END IF;
  IF jsonb_typeof(p_people) <> 'array' OR jsonb_array_length(p_people) NOT BETWEEN 1 AND 5000 THEN RAISE EXCEPTION 'NO_PEOPLE'; END IF;
  v_import := public._payroll_opening_start(p_company_id, p_tax_year, 'certificates', p_source, p_file_name, p_replace);
  SELECT y_start, y_end INTO v_start, v_end FROM public._sars_tax_year_bounds(p_tax_year);
  FOR p IN SELECT value FROM jsonb_array_elements(p_people) LOOP
    v_emp := nullif(p->>'employee_id', '')::uuid;
    IF v_emp IS NULL OR NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.id = v_emp AND e.company_id = p_company_id) THEN
      RAISE EXCEPTION 'BAD_EMPLOYEE' USING DETAIL = coalesce(p->>'source_name', '');
    END IF;
    v_from := (p->>'period_from')::date; v_to := (p->>'period_to')::date;
    IF v_from IS NULL OR v_to IS NULL OR v_from < v_start OR v_to > v_end OR v_to < v_from THEN
      RAISE EXCEPTION 'BAD_PERIOD' USING DETAIL = coalesce(p->>'source_name', '');
    END IF;
    v_cert := nullif(upper(btrim(coalesce(p->>'interim_certificate', ''))), '');
    IF v_cert IS NOT NULL AND v_cert !~ '^[A-Z0-9]{30}$' THEN RAISE EXCEPTION 'BAD_CERTIFICATE' USING DETAIL = coalesce(p->>'source_name', ''); END IF;
    IF jsonb_typeof(p->'codes') <> 'object' THEN RAISE EXCEPTION 'BAD_CODES' USING DETAIL = coalesce(p->>'source_name', ''); END IF;
    BEGIN
      INSERT INTO public.payroll_opening_people (import_id, company_id, tax_year, employee_id, period_from, period_to, interim_certificate, source_name, matched_by)
      VALUES (v_import, p_company_id, p_tax_year, v_emp, v_from, v_to, v_cert, left(coalesce(p->>'source_name', ''), 200), coalesce(p->>'matched_by', 'manual'))
      RETURNING id INTO v_person;
    EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION 'DUPLICATE_PERSON' USING DETAIL = coalesce(p->>'source_name', '');
    END;
    FOR k, v IN SELECT key, value #>> '{}' FROM jsonb_each(p->'codes') LOOP
      IF k !~ '^\d{4}$' THEN RAISE EXCEPTION 'BAD_CODE' USING DETAIL = k; END IF;
      v_codenum := k::int;
      IF NOT (v_codenum BETWEEN 3601 AND 3999 OR v_codenum BETWEEN 4001 AND 4599) THEN RAISE EXCEPTION 'BAD_CODE' USING DETAIL = k; END IF;
      IF v IS NULL OR v !~ '^\d{1,11}(\.\d{1,2})?$' THEN RAISE EXCEPTION 'BAD_AMOUNT' USING DETAIL = k || ': ' || coalesce(v, ''); END IF;
      v_amount := v::numeric;
      CONTINUE WHEN v_amount = 0;
      INSERT INTO public.payroll_opening_amounts (person_id, import_id, company_id, employee_id, tax_year, code, amount)
      VALUES (v_person, v_import, p_company_id, v_emp, p_tax_year, k, v_amount);
      v_total := v_total + v_amount;
    END LOOP;
    v_count := v_count + 1;
  END LOOP;
  UPDATE public.payroll_opening_imports SET row_count = v_count, total_amount = v_total WHERE id = v_import;
  IF auth.uid() IS NOT NULL THEN PERFORM public.write_audit_event(p_company_id, 'payroll.opening.imported', 'payroll_opening_import',
    v_import::text, NULL, (SELECT to_jsonb(i) FROM public.payroll_opening_imports i WHERE i.id = v_import),
    jsonb_build_object('kind', 'certificates', 'tax_year', p_tax_year, 'people', v_count)); END IF;
  RETURN v_import;
END $$;
REVOKE ALL ON FUNCTION public.hr_import_opening_certificates(uuid, integer, text, text, jsonb, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hr_import_opening_certificates(uuid, integer, text, text, jsonb, boolean) TO authenticated, service_role;

-- Monthly EMP201 figures. p_months: [{month: "2026-03-01", paye, sdl, uif, eti, paid_amount, paid_on, prn}].
CREATE OR REPLACE FUNCTION public.hr_import_opening_emp201(
  p_company_id uuid, p_tax_year integer, p_source text, p_file_name text, p_months jsonb, p_replace boolean DEFAULT false)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_import uuid; v_start date; v_end date; m jsonb; v_month date; v_count int := 0; v_total numeric := 0;
  f text; v_vals numeric[]; v_paid numeric; v_paid_on date; v_prn text;
BEGIN
  IF p_source NOT IN ('excel', 'csv', 'template', 'easyfile', 'pdf') THEN RAISE EXCEPTION 'BAD_SOURCE'; END IF;
  IF jsonb_typeof(p_months) <> 'array' OR jsonb_array_length(p_months) NOT BETWEEN 1 AND 12 THEN RAISE EXCEPTION 'NO_MONTHS'; END IF;
  v_import := public._payroll_opening_start(p_company_id, p_tax_year, 'emp201', p_source, p_file_name, p_replace);
  SELECT y_start, y_end INTO v_start, v_end FROM public._sars_tax_year_bounds(p_tax_year);
  FOR m IN SELECT value FROM jsonb_array_elements(p_months) LOOP
    v_month := (m->>'month')::date;
    IF v_month IS NULL OR extract(day FROM v_month) <> 1 OR v_month < v_start OR v_month > v_end THEN RAISE EXCEPTION 'BAD_MONTH' USING DETAIL = coalesce(m->>'month', ''); END IF;
    v_vals := ARRAY[]::numeric[];
    FOREACH f IN ARRAY ARRAY['paye', 'sdl', 'uif', 'eti'] LOOP
      IF coalesce(m->>f, '0') !~ '^\d{1,11}(\.\d{1,2})?$' THEN RAISE EXCEPTION 'BAD_AMOUNT' USING DETAIL = f || ': ' || coalesce(m->>f, ''); END IF;
      v_vals := v_vals || coalesce(m->>f, '0')::numeric;
    END LOOP;
    IF nullif(m->>'paid_amount', '') IS NOT NULL AND (m->>'paid_amount') !~ '^\d{1,11}(\.\d{1,2})?$' THEN RAISE EXCEPTION 'BAD_AMOUNT' USING DETAIL = 'paid_amount'; END IF;
    v_paid := nullif(m->>'paid_amount', '')::numeric;
    v_paid_on := nullif(m->>'paid_on', '')::date;
    v_prn := nullif(btrim(coalesce(m->>'prn', '')), '');
    IF v_prn IS NOT NULL AND length(v_prn) NOT BETWEEN 5 AND 40 THEN RAISE EXCEPTION 'BAD_PRN' USING DETAIL = v_prn; END IF;
    BEGIN
      INSERT INTO public.payroll_opening_emp201 (import_id, company_id, tax_year, month, paye, sdl, uif, eti, paid_amount, paid_on, prn)
      VALUES (v_import, p_company_id, p_tax_year, v_month, v_vals[1], v_vals[2], v_vals[3], v_vals[4], v_paid, v_paid_on, v_prn);
    EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION 'DUPLICATE_MONTH' USING DETAIL = v_month::text;
    END;
    v_count := v_count + 1; v_total := v_total + v_vals[1] + v_vals[2] + v_vals[3];
  END LOOP;
  UPDATE public.payroll_opening_imports SET row_count = v_count, total_amount = v_total WHERE id = v_import;
  IF auth.uid() IS NOT NULL THEN PERFORM public.write_audit_event(p_company_id, 'payroll.opening.imported', 'payroll_opening_import',
    v_import::text, NULL, (SELECT to_jsonb(i) FROM public.payroll_opening_imports i WHERE i.id = v_import),
    jsonb_build_object('kind', 'emp201', 'tax_year', p_tax_year, 'months', v_count)); END IF;
  RETURN v_import;
END $$;
REVOKE ALL ON FUNCTION public.hr_import_opening_emp201(uuid, integer, text, text, jsonb, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hr_import_opening_emp201(uuid, integer, text, text, jsonb, boolean) TO authenticated, service_role;

-- Remove an import (kept, marked removed, with the reason; audited).
CREATE OR REPLACE FUNCTION public.hr_remove_opening_import(p_import_id uuid, p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_old public.payroll_opening_imports;
BEGIN
  SELECT * INTO v_old FROM public.payroll_opening_imports WHERE id = p_import_id FOR UPDATE;
  IF v_old.id IS NULL OR v_old.removed_at IS NOT NULL THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF NOT public._payroll_hr_allowed(v_old.company_id) THEN RAISE EXCEPTION 'NOT_ALLOWED' USING ERRCODE = '42501'; END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) < 3 THEN RAISE EXCEPTION 'REASON_REQUIRED'; END IF;
  UPDATE public.payroll_opening_imports SET removed_at = now(), removed_by = auth.uid(), removed_reason = left(btrim(p_reason), 300)
   WHERE id = p_import_id;
  IF auth.uid() IS NOT NULL THEN PERFORM public.write_audit_event(v_old.company_id, 'payroll.opening.removed', 'payroll_opening_import',
    v_old.id::text, to_jsonb(v_old), NULL, jsonb_build_object('reason', btrim(p_reason))); END IF;
END $$;
REVOKE ALL ON FUNCTION public.hr_remove_opening_import(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hr_remove_opening_import(uuid, text) TO authenticated, service_role;
