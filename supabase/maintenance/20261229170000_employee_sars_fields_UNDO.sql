-- Undo of 20261229170000_employee_sars_fields.sql. Drops the SARS fields and everything typed into them.
ALTER TABLE public.employees
  DROP CONSTRAINT IF EXISTS employees_id_type_check,
  DROP CONSTRAINT IF EXISTS employees_passport_country_check,
  DROP CONSTRAINT IF EXISTS employees_res_country_check,
  DROP CONSTRAINT IF EXISTS employees_res_lengths_check;
ALTER TABLE public.employees
  DROP COLUMN IF EXISTS id_type, DROP COLUMN IF EXISTS passport_country, DROP COLUMN IF EXISTS res_unit, DROP COLUMN IF EXISTS res_complex,
  DROP COLUMN IF EXISTS res_street_number, DROP COLUMN IF EXISTS res_street, DROP COLUMN IF EXISTS res_suburb, DROP COLUMN IF EXISTS res_city,
  DROP COLUMN IF EXISTS res_postal_code, DROP COLUMN IF EXISTS res_country;
