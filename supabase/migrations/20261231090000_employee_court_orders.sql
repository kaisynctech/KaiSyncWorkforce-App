-- Court orders and other orders to deduct from pay (31 Dec 2026).
--   garnishee   : emoluments attachment order, Magistrates' Courts Act s65J. All of them together may not be more than 25% of
--                 basic salary; the employer may keep up to 5% commission from what it pays the creditor (s65J(10)).
--   maintenance : attachment of emoluments, Maintenance Act s28.
--   sars        : third-party appointment by SARS (Tax Administration Act s179).
--   other       : any other order HR must carry out.
-- Deductions after tax. Each payslip gets a deduction line "co:<id>" while the order runs; what has been paid is worked out
-- from approved and paid payslips (plus paid_before: what was paid before the order was put on KaiSync).
-- HR and the owner only; every change is written to the audit trail.

CREATE TABLE IF NOT EXISTS public.employee_court_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('garnishee', 'maintenance', 'sars', 'other')),
  payee text NOT NULL CHECK (length(btrim(payee)) BETWEEN 1 AND 80),
  reference text CHECK (reference IS NULL OR length(reference) <= 60),
  pay_to text CHECK (pay_to IS NULL OR length(pay_to) <= 200),
  monthly_amount numeric(12,2) NOT NULL CHECK (monthly_amount > 0 AND monthly_amount < 1000000),
  total_owed numeric(12,2) CHECK (total_owed IS NULL OR (total_owed > 0 AND total_owed < 100000000)),
  paid_before numeric(12,2) NOT NULL DEFAULT 0 CHECK (paid_before >= 0 AND paid_before < 100000000),
  commission_percent numeric(5,2) NOT NULL DEFAULT 0 CHECK (commission_percent >= 0 AND commission_percent <= 5),
  starts_on date NOT NULL,
  ends_on date,
  note text CHECK (note IS NULL OR length(note) <= 300),
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_on IS NULL OR ends_on >= starts_on),
  CHECK (kind = 'garnishee' OR commission_percent = 0)
);
COMMENT ON TABLE public.employee_court_orders IS
  'Garnishee, maintenance, SARS and other orders deducted from pay every month from starts_on until ends_on or until total_owed is paid. See migration 20261231090000.';
CREATE INDEX IF NOT EXISTS employee_court_orders_employee_idx ON public.employee_court_orders (employee_id);
CREATE INDEX IF NOT EXISTS employee_court_orders_company_idx ON public.employee_court_orders (company_id);

ALTER TABLE public.employee_court_orders ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS employee_court_orders_hr ON public.employee_court_orders;
CREATE POLICY employee_court_orders_hr ON public.employee_court_orders FOR ALL TO authenticated
  USING (company_id = ANY (public.user_company_ids()) AND public.role_is_hr_or_above(public.get_my_role(company_id)))
  WITH CHECK (
    company_id = ANY (public.user_company_ids()) AND public.role_is_hr_or_above(public.get_my_role(company_id))
    AND EXISTS (SELECT 1 FROM public.employees e WHERE e.id = employee_id AND e.company_id = employee_court_orders.company_id)
  );
REVOKE ALL ON public.employee_court_orders FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.employee_court_orders TO authenticated;

CREATE OR REPLACE FUNCTION public._employee_court_orders_audit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.employee_court_orders%ROWTYPE := coalesce(NEW, OLD);
BEGIN
  IF TG_OP = 'UPDATE' THEN NEW.updated_at := now(); END IF;
  BEGIN
    PERFORM public.write_audit_event(r.company_id, 'employee.court_order.' || lower(TG_OP), 'employee', r.employee_id::text,
      CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE to_jsonb(OLD) - 'created_by' - 'created_at' - 'updated_at' END,
      CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE to_jsonb(NEW) - 'created_by' - 'created_at' - 'updated_at' END,
      '{}'::jsonb);
  EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'audit_write_failed: % %', SQLSTATE, SQLERRM;
  END;
  RETURN coalesce(NEW, OLD);
END $$;
DROP TRIGGER IF EXISTS trg_employee_court_orders_audit ON public.employee_court_orders;
CREATE TRIGGER trg_employee_court_orders_audit BEFORE INSERT OR UPDATE OR DELETE ON public.employee_court_orders
  FOR EACH ROW EXECUTE FUNCTION public._employee_court_orders_audit();
