-- Undo 20261223130000_sunday_holiday_pay.sql
-- Removes the approval check, the pay record and the employee rule columns.
-- NOTE: this deletes the pay records. Run only if the change has to be rolled back.

BEGIN;

DROP TRIGGER IF EXISTS trg_payroll_sunday_holiday_approval_check ON public.payment_approvals;
DROP FUNCTION IF EXISTS public._payroll_sunday_holiday_approval_check();

DROP TRIGGER IF EXISTS trg_payroll_sunday_holiday_records ON public.payment_approvals;
DROP FUNCTION IF EXISTS public._payroll_sunday_holiday_records();

DROP TRIGGER IF EXISTS trg_payroll_pay_records_locked ON public.payroll_pay_records;
DROP TABLE IF EXISTS public.payroll_pay_records;
DROP FUNCTION IF EXISTS public._payroll_pay_records_locked();
DROP FUNCTION IF EXISTS public._pay_record_actor(uuid, uuid);
DROP FUNCTION IF EXISTS public._pay_record_money(numeric);

DROP FUNCTION IF EXISTS public.hr_set_employee_sunday_holiday(uuid, text, text, numeric, numeric);

ALTER TABLE public.payment_approvals DROP COLUMN IF EXISTS sunday_holiday;

ALTER TABLE public.employees DROP CONSTRAINT IF EXISTS employees_sunday_holiday_agreement_rates_check;
ALTER TABLE public.employees DROP CONSTRAINT IF EXISTS employees_sunday_holiday_rule_check;
ALTER TABLE public.employees
  DROP COLUMN IF EXISTS sunday_holiday_agreement_holiday,
  DROP COLUMN IF EXISTS sunday_holiday_agreement_sunday,
  DROP COLUMN IF EXISTS sunday_holiday_agreement,
  DROP COLUMN IF EXISTS sunday_holiday_rule;

COMMIT;
