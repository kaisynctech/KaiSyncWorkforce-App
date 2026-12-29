-- 29 Dec 2026: IRP5 / IT3(a) certificate register (SARS BRS v25.3.0, code 3010; Guide PAYE-AE-06-G08 2027).
-- * Every issued certificate: number, type, reason code, period, figures (SARS codes) and the person's and
--   employer's details as issued. Corrections = cancel + issue a new certificate (SARS rule); nothing is deleted.
-- * Certificate number (30): company PAYE reference (10) + tax year (4) + 02 (final) + 14 digits from a per-company
--   counter. Made here, under a lock, so a number is never repeated or reused. A final number from the old payroll
--   (same PAYE reference, same year, 02) may be kept, as SARS requires.
-- * Release to employees: after SARS accepts the EMP501 (all at once), or one certificate early (leavers).
--   Employees signed in can read their own released, not-cancelled certificates.
-- Undo: supabase/maintenance/20261229180000_payroll_certificates_UNDO.sql
CREATE TABLE IF NOT EXISTS public.payroll_certificates (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id         uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  tax_year           integer NOT NULL CHECK (tax_year BETWEEN 2020 AND 2100),
  employee_id        uuid REFERENCES public.employees(id) ON DELETE SET NULL,
  certificate_number text NOT NULL UNIQUE CHECK (certificate_number ~ '^[A-Z0-9]{30}$'),
  cert_type          text NOT NULL CHECK (cert_type IN ('IRP5', 'IT3(a)')),
  reason_code        smallint CHECK (reason_code IS NULL OR reason_code BETWEEN 2 AND 10),
  period_from        date NOT NULL,
  period_to          date NOT NULL,
  codes              jsonb NOT NULL CHECK (jsonb_typeof(codes) = 'object'),
  person             jsonb NOT NULL CHECK (jsonb_typeof(person) = 'object'),
  employer           jsonb NOT NULL CHECK (jsonb_typeof(employer) = 'object'),
  status             text NOT NULL DEFAULT 'issued' CHECK (status IN ('issued', 'cancelled')),
  issued_by          uuid,
  issued_at          timestamptz NOT NULL DEFAULT now(),
  cancelled_by       uuid,
  cancelled_at       timestamptz,
  cancel_reason      text,
  released_by        uuid,
  released_at        timestamptz,
  CONSTRAINT payroll_certificates_period CHECK (period_to >= period_from),
  CONSTRAINT payroll_certificates_reason CHECK ((cert_type = 'IRP5' AND reason_code IS NULL) OR (cert_type = 'IT3(a)' AND reason_code IS NOT NULL)),
  CONSTRAINT payroll_certificates_cancel CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS payroll_certificates_one_active
  ON public.payroll_certificates (company_id, tax_year, employee_id) WHERE status = 'issued';
CREATE INDEX IF NOT EXISTS payroll_certificates_company ON public.payroll_certificates (company_id, tax_year);
CREATE INDEX IF NOT EXISTS payroll_certificates_employee ON public.payroll_certificates (employee_id);

CREATE TABLE IF NOT EXISTS public.payroll_certificate_counters (
  company_id uuid PRIMARY KEY REFERENCES public.companies(id) ON DELETE CASCADE,
  last_no    bigint NOT NULL DEFAULT 0 CHECK (last_no >= 0)
);

CREATE TABLE IF NOT EXISTS public.payroll_emp501_acceptance (
  company_id  uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  tax_year    integer NOT NULL CHECK (tax_year BETWEEN 2020 AND 2100),
  accepted_on date NOT NULL,
  recorded_by uuid,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, tax_year)
);

ALTER TABLE public.payroll_certificates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payroll_certificate_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payroll_emp501_acceptance ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS payroll_certificates_hr_read ON public.payroll_certificates;
CREATE POLICY payroll_certificates_hr_read ON public.payroll_certificates FOR SELECT TO authenticated
  USING (company_id = ANY (public.user_company_ids()) AND public.role_is_hr_or_above(public.get_my_role(company_id)));
DROP POLICY IF EXISTS payroll_certificates_own_read ON public.payroll_certificates;
CREATE POLICY payroll_certificates_own_read ON public.payroll_certificates FOR SELECT TO authenticated
  USING (status = 'issued' AND released_at IS NOT NULL
         AND employee_id IN (SELECT e.id FROM public.employees e WHERE e.user_id = auth.uid()));
DROP POLICY IF EXISTS payroll_emp501_acceptance_hr_read ON public.payroll_emp501_acceptance;
CREATE POLICY payroll_emp501_acceptance_hr_read ON public.payroll_emp501_acceptance FOR SELECT TO authenticated
  USING (company_id = ANY (public.user_company_ids()) AND public.role_is_hr_or_above(public.get_my_role(company_id)));
REVOKE ALL ON public.payroll_certificates, public.payroll_certificate_counters, public.payroll_emp501_acceptance FROM anon, authenticated;
GRANT SELECT ON public.payroll_certificates, public.payroll_emp501_acceptance TO authenticated;

-- SARS modulus 10 check (BRS Appendix B 8.1 / 8.2): income tax numbers as they are; PAYE / SDL / UIF references
-- with the first character replaced by 4.
CREATE OR REPLACE FUNCTION public._sars_mod10_ok(p_ref text)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE v text; t int := 0; d int; i int;
BEGIN
  IF p_ref IS NULL OR p_ref !~ '^[0-9LU][0-9]{9}$' THEN RETURN false; END IF;
  v := CASE WHEN left(p_ref, 1) IN ('0', '1', '2', '3', '9') THEN p_ref ELSE '4' || substr(p_ref, 2) END;
  FOR i IN 1..9 LOOP
    d := substr(v, i, 1)::int;
    IF i % 2 = 1 THEN d := d * 2; IF d > 9 THEN d := d - 9; END IF; END IF;
    t := t + d;
  END LOOP;
  RETURN substr(v, 10, 1)::int = (10 - t % 10) % 10;
END $$;

-- Issue certificates. p_certificates: [{employee_id, cert_type, reason_code, period_from, period_to, codes, person,
-- keep_number}]. codes: {"3601": 123456, "4102": 1234.56, ...}. Returns the numbers given.
CREATE OR REPLACE FUNCTION public.hr_issue_certificates(p_company_id uuid, p_tax_year integer, p_certificates jsonb)
RETURNS TABLE (employee_id uuid, certificate_number text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  c jsonb; v_prefs jsonb; v_ref text; v_details jsonb; v_employer jsonb; v_name text;
  v_start date; v_end date; v_emp uuid; v_type text; v_reason smallint; v_from date; v_to date;
  v_no text; v_next bigint; v_keep text; k text; v_val text; v_id uuid; v_count int := 0;
BEGIN
  IF NOT public._payroll_hr_allowed(p_company_id) THEN RAISE EXCEPTION 'NOT_ALLOWED' USING ERRCODE = '42501'; END IF;
  IF p_tax_year IS NULL OR p_tax_year NOT BETWEEN 2020 AND 2100 THEN RAISE EXCEPTION 'BAD_TAX_YEAR'; END IF;
  IF jsonb_typeof(p_certificates) <> 'array' OR jsonb_array_length(p_certificates) = 0 THEN RAISE EXCEPTION 'NO_CERTIFICATES'; END IF;
  SELECT y_start, y_end INTO v_start, v_end FROM public._sars_tax_year_bounds(p_tax_year);

  SELECT coalesce(cs.payroll_preferences, '{}'::jsonb) INTO v_prefs FROM public.company_settings cs WHERE cs.company_id = p_company_id;
  v_prefs := coalesce(v_prefs, '{}'::jsonb);
  v_ref := regexp_replace(coalesce(v_prefs->>'paye_reference', ''), '\s', '', 'g');
  IF v_ref = '' THEN RAISE EXCEPTION 'NO_PAYE_REFERENCE'; END IF;
  IF NOT public._sars_mod10_ok(v_ref) THEN RAISE EXCEPTION 'BAD_PAYE_REFERENCE'; END IF;
  SELECT name INTO v_name FROM public.companies WHERE id = p_company_id;
  v_details := coalesce(v_prefs->'sars_details', '{}'::jsonb);
  v_employer := jsonb_build_object(
    'trading_name', coalesce(nullif(btrim(v_details->>'trading_name'), ''), v_name),
    'paye_reference', v_ref, 'sdl_reference', coalesce(v_prefs->>'sdl_reference', ''), 'uif_reference', coalesce(v_prefs->>'uif_reference', ''),
    'details', v_details);

  INSERT INTO public.payroll_certificate_counters (company_id) VALUES (p_company_id) ON CONFLICT (company_id) DO NOTHING;
  PERFORM 1 FROM public.payroll_certificate_counters WHERE company_id = p_company_id FOR UPDATE;

  FOR c IN SELECT * FROM jsonb_array_elements(p_certificates) LOOP
    v_emp := (c->>'employee_id')::uuid;
    IF NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.id = v_emp AND e.company_id = p_company_id) THEN
      RAISE EXCEPTION 'BAD_EMPLOYEE' USING DETAIL = coalesce(c->>'employee_id', ''); END IF;
    IF EXISTS (SELECT 1 FROM public.payroll_certificates x WHERE x.company_id = p_company_id AND x.tax_year = p_tax_year AND x.employee_id = v_emp AND x.status = 'issued') THEN
      RAISE EXCEPTION 'ALREADY_ISSUED' USING DETAIL = v_emp::text; END IF;
    v_type := c->>'cert_type';
    IF v_type NOT IN ('IRP5', 'IT3(a)') THEN RAISE EXCEPTION 'BAD_TYPE' USING DETAIL = v_emp::text; END IF;
    IF v_type = 'IRP5' AND left(v_ref, 1) IN ('0', '1', '2', '3', '9') THEN RAISE EXCEPTION 'IRP5_NEEDS_PAYE_REFERENCE'; END IF;
    v_reason := CASE WHEN v_type = 'IT3(a)' THEN nullif(c->>'reason_code', '')::smallint END;
    IF v_type = 'IT3(a)' AND (v_reason IS NULL OR v_reason NOT IN (2, 3, 4, 5, 6, 7, 8, 9, 10)) THEN RAISE EXCEPTION 'BAD_REASON' USING DETAIL = v_emp::text; END IF;
    v_from := (c->>'period_from')::date; v_to := (c->>'period_to')::date;
    IF v_from IS NULL OR v_to IS NULL OR v_from < v_start OR v_to > v_end OR v_to < v_from THEN RAISE EXCEPTION 'BAD_PERIOD' USING DETAIL = v_emp::text; END IF;
    IF jsonb_typeof(c->'codes') <> 'object' OR jsonb_typeof(c->'person') <> 'object' THEN RAISE EXCEPTION 'BAD_CERTIFICATE' USING DETAIL = v_emp::text; END IF;
    FOR k, v_val IN SELECT key, value #>> '{}' FROM jsonb_each(c->'codes') LOOP
      IF k !~ '^(3[6-9][0-9]{2}|4[0-5][0-9]{2})$' THEN RAISE EXCEPTION 'BAD_CODE' USING DETAIL = k; END IF;
      IF v_val !~ '^[0-9]{1,13}(\.[0-9]{1,2})?$' THEN RAISE EXCEPTION 'BAD_AMOUNT' USING DETAIL = k; END IF;
    END LOOP;
    IF v_type = 'IRP5' AND coalesce((c->'codes'->>'4102')::numeric, 0) + coalesce((c->'codes'->>'4115')::numeric, 0) <= 0 THEN RAISE EXCEPTION 'IRP5_WITHOUT_PAYE' USING DETAIL = v_emp::text; END IF;
    IF v_type = 'IT3(a)' AND coalesce((c->'codes'->>'4102')::numeric, 0) + coalesce((c->'codes'->>'4115')::numeric, 0) > 0 THEN RAISE EXCEPTION 'IT3A_WITH_PAYE' USING DETAIL = v_emp::text; END IF;

    v_keep := upper(btrim(coalesce(c->>'keep_number', '')));
    IF v_keep <> '' THEN
      IF v_keep !~ '^[A-Z0-9]{30}$' OR left(v_keep, 16) <> v_ref || p_tax_year::text || '02' THEN RAISE EXCEPTION 'BAD_KEEP_NUMBER' USING DETAIL = v_keep; END IF;
      IF EXISTS (SELECT 1 FROM public.payroll_certificates x WHERE x.certificate_number = v_keep) THEN RAISE EXCEPTION 'NUMBER_USED' USING DETAIL = v_keep; END IF;
      v_no := v_keep;
    ELSE
      LOOP
        UPDATE public.payroll_certificate_counters SET last_no = last_no + 1 WHERE company_id = p_company_id RETURNING last_no INTO v_next;
        v_no := v_ref || p_tax_year::text || '02' || lpad(v_next::text, 14, '0');
        EXIT WHEN NOT EXISTS (SELECT 1 FROM public.payroll_certificates x WHERE x.certificate_number = v_no);
      END LOOP;
    END IF;

    INSERT INTO public.payroll_certificates (company_id, tax_year, employee_id, certificate_number, cert_type, reason_code, period_from, period_to, codes, person, employer, issued_by)
    VALUES (p_company_id, p_tax_year, v_emp, v_no, v_type, v_reason, v_from, v_to, c->'codes', c->'person', v_employer, auth.uid())
    RETURNING id INTO v_id;
    IF auth.uid() IS NOT NULL THEN PERFORM public.write_audit_event(p_company_id, 'payroll.certificate.issued', 'payroll_certificate', v_id::text, NULL,
      jsonb_build_object('certificate_number', v_no, 'cert_type', v_type, 'employee_id', v_emp, 'tax_year', p_tax_year), NULL); END IF;
    v_count := v_count + 1;
    employee_id := v_emp; certificate_number := v_no; RETURN NEXT;
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.hr_issue_certificates(uuid, integer, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hr_issue_certificates(uuid, integer, jsonb) TO authenticated, service_role;

-- Cancel a certificate (SARS: corrections are a cancellation and a new certificate). The number is never reused.
CREATE OR REPLACE FUNCTION public.hr_cancel_certificate(p_certificate_id uuid, p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v public.payroll_certificates;
BEGIN
  SELECT * INTO v FROM public.payroll_certificates WHERE id = p_certificate_id FOR UPDATE;
  IF v.id IS NULL OR NOT public._payroll_hr_allowed(v.company_id) THEN RAISE EXCEPTION 'NOT_ALLOWED' USING ERRCODE = '42501'; END IF;
  IF v.status = 'cancelled' THEN RAISE EXCEPTION 'ALREADY_CANCELLED'; END IF;
  IF length(btrim(coalesce(p_reason, ''))) < 3 THEN RAISE EXCEPTION 'REASON_REQUIRED'; END IF;
  UPDATE public.payroll_certificates SET status = 'cancelled', cancelled_at = now(), cancelled_by = auth.uid(), cancel_reason = left(btrim(p_reason), 300)
   WHERE id = p_certificate_id;
  IF auth.uid() IS NOT NULL THEN PERFORM public.write_audit_event(v.company_id, 'payroll.certificate.cancelled', 'payroll_certificate', v.id::text,
    jsonb_build_object('certificate_number', v.certificate_number, 'status', v.status), jsonb_build_object('status', 'cancelled'), jsonb_build_object('reason', btrim(p_reason))); END IF;
END $$;
REVOKE ALL ON FUNCTION public.hr_cancel_certificate(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hr_cancel_certificate(uuid, text) TO authenticated, service_role;

-- SARS accepted the EMP501: record the date and release the year's certificates to the employees.
CREATE OR REPLACE FUNCTION public.hr_record_emp501_accepted(p_company_id uuid, p_tax_year integer, p_accepted_on date)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_n int;
BEGIN
  IF NOT public._payroll_hr_allowed(p_company_id) THEN RAISE EXCEPTION 'NOT_ALLOWED' USING ERRCODE = '42501'; END IF;
  IF p_accepted_on IS NULL OR p_accepted_on > current_date + 1 OR p_accepted_on < make_date(p_tax_year - 1, 3, 1) THEN RAISE EXCEPTION 'BAD_DATE'; END IF;
  INSERT INTO public.payroll_emp501_acceptance (company_id, tax_year, accepted_on, recorded_by)
  VALUES (p_company_id, p_tax_year, p_accepted_on, auth.uid())
  ON CONFLICT (company_id, tax_year) DO UPDATE SET accepted_on = EXCLUDED.accepted_on, recorded_by = EXCLUDED.recorded_by, recorded_at = now();
  UPDATE public.payroll_certificates SET released_at = now(), released_by = auth.uid()
   WHERE company_id = p_company_id AND tax_year = p_tax_year AND status = 'issued' AND released_at IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF auth.uid() IS NOT NULL THEN PERFORM public.write_audit_event(p_company_id, 'payroll.emp501.accepted', 'payroll_emp501', p_tax_year::text, NULL,
    jsonb_build_object('accepted_on', p_accepted_on, 'released', v_n), NULL); END IF;
  RETURN v_n;
END $$;
REVOKE ALL ON FUNCTION public.hr_record_emp501_accepted(uuid, integer, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hr_record_emp501_accepted(uuid, integer, date) TO authenticated, service_role;

-- Release one certificate early (SARS allows it for people who resigned, retired or died).
CREATE OR REPLACE FUNCTION public.hr_release_certificate(p_certificate_id uuid, p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v public.payroll_certificates;
BEGIN
  SELECT * INTO v FROM public.payroll_certificates WHERE id = p_certificate_id FOR UPDATE;
  IF v.id IS NULL OR NOT public._payroll_hr_allowed(v.company_id) THEN RAISE EXCEPTION 'NOT_ALLOWED' USING ERRCODE = '42501'; END IF;
  IF v.status <> 'issued' THEN RAISE EXCEPTION 'CANCELLED'; END IF;
  IF length(btrim(coalesce(p_reason, ''))) < 3 THEN RAISE EXCEPTION 'REASON_REQUIRED'; END IF;
  UPDATE public.payroll_certificates SET released_at = coalesce(released_at, now()), released_by = coalesce(released_by, auth.uid()) WHERE id = p_certificate_id;
  IF auth.uid() IS NOT NULL THEN PERFORM public.write_audit_event(v.company_id, 'payroll.certificate.released', 'payroll_certificate', v.id::text, NULL,
    jsonb_build_object('certificate_number', v.certificate_number), jsonb_build_object('reason', btrim(p_reason))); END IF;
END $$;
REVOKE ALL ON FUNCTION public.hr_release_certificate(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hr_release_certificate(uuid, text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public._sars_mod10_ok(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._sars_mod10_ok(text) TO authenticated, service_role;
