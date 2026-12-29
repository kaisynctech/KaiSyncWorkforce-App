-- UNDO of 20261229150000_payroll_opening_imports.sql — removes the "Before KaiSync" import tables and functions.
-- WARNING: this deletes any figures imported with them. Nothing else uses these tables.
DROP FUNCTION IF EXISTS public.hr_remove_opening_import(uuid, text);
DROP FUNCTION IF EXISTS public.hr_import_opening_emp201(uuid, integer, text, text, jsonb, boolean);
DROP FUNCTION IF EXISTS public.hr_import_opening_certificates(uuid, integer, text, text, jsonb, boolean);
DROP FUNCTION IF EXISTS public._payroll_opening_start(uuid, integer, text, text, text, boolean);
DROP FUNCTION IF EXISTS public._sars_tax_year_bounds(integer);
DROP TABLE IF EXISTS public.payroll_opening_emp201;
DROP TABLE IF EXISTS public.payroll_opening_amounts;
DROP TABLE IF EXISTS public.payroll_opening_people;
DROP TABLE IF EXISTS public.payroll_opening_imports;
