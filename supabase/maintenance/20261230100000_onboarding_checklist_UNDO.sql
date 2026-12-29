-- UNDO for 20261230100000_onboarding_checklist.sql. WARNING: deletes the company onboarding items and all ticks.
DROP FUNCTION IF EXISTS public.hr_set_onboarding_tick(uuid, uuid, boolean, text);
DROP FUNCTION IF EXISTS public.hr_save_onboarding_item(uuid, uuid, text, boolean);
DROP TABLE IF EXISTS public.employee_onboarding_ticks;
DROP TABLE IF EXISTS public.company_onboarding_items;
