-- Company contributions and fringe benefits (30 Dec 2026). Not paid in cash; taxed through PAYE (SARS Guide for Employers
-- in respect of Employees' Tax 2027, Seventh Schedule) and part of UIF remuneration (UIC Act s1: Fourth Schedule
-- remuneration, which includes taxable benefits).
--   pension / provident / retirement_annuity: company contribution, IRP5 3817 / 3825 / 3828; counts as the person's own
--     contribution for the retirement deduction (4001 / 4003 / 4006, company part 4472 / 4473 / 4475).
--   medical_aid: company contribution, IRP5 3810 and 4474 (also in 4005); medical scheme fees tax credit applies.
--   company_car: 3.5% (3.25% with a maintenance plan) of the determined value a month, less what the person pays for
--     private use; PAYE on 80% (20% when at least 80% business use). IRP5 3802 and 4582.
--   other: any other taxable benefit at the value HR enters, IRP5 3801.
-- 1. employee_benefits: what each person gets every month until it ends.
-- 2. payment_approvals.benefits: the benefits worked out for that payslip (written by the payroll function).

CREATE TABLE IF NOT EXISTS public.employee_benefits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('pension', 'provident', 'retirement_annuity', 'medical_aid', 'company_car', 'other')),
  label text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 60),
  -- Company amount a month (all kinds but company_car), or a % of the salary line (retirement funds only).
  amount numeric(12,2) CHECK (amount IS NULL OR (amount >= 0 AND amount < 1000000)),
  percent numeric(6,3) CHECK (percent IS NULL OR (percent > 0 AND percent <= 100)),
  -- company_car only.
  car_value numeric(12,2) CHECK (car_value IS NULL OR (car_value > 0 AND car_value < 100000000)),
  car_maintenance_plan boolean NOT NULL DEFAULT false,
  business_use_80 boolean NOT NULL DEFAULT false,
  employee_pays numeric(12,2) NOT NULL DEFAULT 0 CHECK (employee_pays >= 0 AND employee_pays < 1000000),
  starts_on date NOT NULL,
  ends_on date,
  note text CHECK (note IS NULL OR length(note) <= 200),
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_on IS NULL OR ends_on >= starts_on),
  CHECK (
    (kind = 'company_car' AND car_value IS NOT NULL AND amount IS NULL AND percent IS NULL)
    OR (kind IN ('pension', 'provident', 'retirement_annuity') AND car_value IS NULL AND ((amount IS NOT NULL) <> (percent IS NOT NULL)))
    OR (kind IN ('medical_aid', 'other') AND car_value IS NULL AND amount IS NOT NULL AND percent IS NULL)
  )
);
COMMENT ON TABLE public.employee_benefits IS
  'Company contributions and fringe benefits, every month from starts_on until ends_on. Not paid in cash; taxed through PAYE and part of UIF remuneration. See migration 20261230130000.';
CREATE INDEX IF NOT EXISTS employee_benefits_employee_idx ON public.employee_benefits (employee_id);
CREATE INDEX IF NOT EXISTS employee_benefits_company_idx ON public.employee_benefits (company_id);

ALTER TABLE public.employee_benefits ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS employee_benefits_hr ON public.employee_benefits;
CREATE POLICY employee_benefits_hr ON public.employee_benefits FOR ALL TO authenticated
  USING (company_id = ANY (public.user_company_ids()) AND public.role_is_hr_or_above(public.get_my_role(company_id)))
  WITH CHECK (
    company_id = ANY (public.user_company_ids()) AND public.role_is_hr_or_above(public.get_my_role(company_id))
    AND EXISTS (SELECT 1 FROM public.employees e WHERE e.id = employee_id AND e.company_id = employee_benefits.company_id)
  );
REVOKE ALL ON public.employee_benefits FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.employee_benefits TO authenticated;

CREATE OR REPLACE FUNCTION public._employee_benefits_audit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.employee_benefits%ROWTYPE := coalesce(NEW, OLD);
BEGIN
  IF TG_OP = 'UPDATE' THEN NEW.updated_at := now(); END IF;
  BEGIN
    PERFORM public.write_audit_event(r.company_id, 'employee.benefit.' || lower(TG_OP), 'employee', r.employee_id::text,
      CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE to_jsonb(OLD) - 'created_by' - 'created_at' - 'updated_at' END,
      CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE to_jsonb(NEW) - 'created_by' - 'created_at' - 'updated_at' END,
      '{}'::jsonb);
  EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'audit_write_failed: % %', SQLSTATE, SQLERRM;
  END;
  RETURN coalesce(NEW, OLD);
END $$;
DROP TRIGGER IF EXISTS trg_employee_benefits_audit ON public.employee_benefits;
CREATE TRIGGER trg_employee_benefits_audit BEFORE INSERT OR UPDATE OR DELETE ON public.employee_benefits
  FOR EACH ROW EXECUTE FUNCTION public._employee_benefits_audit();

ALTER TABLE public.payment_approvals ADD COLUMN IF NOT EXISTS benefits jsonb;
COMMENT ON COLUMN public.payment_approvals.benefits IS
  'Company contributions and fringe benefits worked out for this payslip (not paid in cash): {items:[{id,kind,label,value,taxable,irp5}], totals:{value,taxable,retirement,medical}}.';
