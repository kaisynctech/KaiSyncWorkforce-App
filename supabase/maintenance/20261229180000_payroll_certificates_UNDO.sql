-- Undo of 20261229180000_payroll_certificates.sql. Removes the certificate register and EVERY certificate in it.
-- Only for before go-live: once certificates are issued to SARS or employees, keep the register.
DROP FUNCTION IF EXISTS public.hr_release_certificate(uuid, text);
DROP FUNCTION IF EXISTS public.hr_record_emp501_accepted(uuid, integer, date);
DROP FUNCTION IF EXISTS public.hr_cancel_certificate(uuid, text);
DROP FUNCTION IF EXISTS public.hr_issue_certificates(uuid, integer, jsonb);
DROP FUNCTION IF EXISTS public._sars_mod10_ok(text);
DROP TABLE IF EXISTS public.payroll_emp501_acceptance;
DROP TABLE IF EXISTS public.payroll_certificate_counters;
DROP TABLE IF EXISTS public.payroll_certificates;
