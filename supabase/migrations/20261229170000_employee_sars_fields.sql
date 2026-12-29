-- 29 Dec 2026: SARS fields on the employee for IRP5 / IT3(a) (BRS v25.3.0).
--  * id_type: what id_number holds: sa_id, passport, asylum (asylum seeker permit) or refugee. Empty = worked out
--    from id_number (a valid 13-digit SA ID is sa_id).
--  * passport_country: SARS 3-letter country of issue (code 3075), needed with a passport.
--  * res_*: home address in the parts SARS asks for (codes 3144-3150, 3285). The old one-line address stays.
-- HR (or above) edits them like the other employee fields: column UPDATE grant + the existing employees_update policy.
-- Undo: supabase/maintenance/20261229170000_employee_sars_fields_UNDO.sql (drops the columns and what was typed in them).
ALTER TABLE public.employees
  ADD COLUMN IF NOT EXISTS id_type text,
  ADD COLUMN IF NOT EXISTS passport_country text,
  ADD COLUMN IF NOT EXISTS res_unit text,
  ADD COLUMN IF NOT EXISTS res_complex text,
  ADD COLUMN IF NOT EXISTS res_street_number text,
  ADD COLUMN IF NOT EXISTS res_street text,
  ADD COLUMN IF NOT EXISTS res_suburb text,
  ADD COLUMN IF NOT EXISTS res_city text,
  ADD COLUMN IF NOT EXISTS res_postal_code text,
  ADD COLUMN IF NOT EXISTS res_country text;

ALTER TABLE public.employees
  ADD CONSTRAINT employees_id_type_check CHECK (id_type IS NULL OR id_type IN ('sa_id', 'passport', 'asylum', 'refugee')),
  ADD CONSTRAINT employees_passport_country_check CHECK (passport_country IS NULL OR passport_country ~ '^[A-Z]{3}$'),
  ADD CONSTRAINT employees_res_country_check CHECK (res_country IS NULL OR res_country ~ '^[A-Z]{2}$'),
  ADD CONSTRAINT employees_res_lengths_check CHECK (
    coalesce(length(res_unit), 0) <= 8 AND coalesce(length(res_complex), 0) <= 26 AND coalesce(length(res_street_number), 0) <= 8
    AND coalesce(length(res_street), 0) <= 26 AND coalesce(length(res_suburb), 0) <= 33 AND coalesce(length(res_city), 0) <= 21
    AND coalesce(length(res_postal_code), 0) <= 10);

GRANT UPDATE (id_type, passport_country, res_unit, res_complex, res_street_number, res_street, res_suburb, res_city, res_postal_code, res_country)
  ON public.employees TO authenticated;
