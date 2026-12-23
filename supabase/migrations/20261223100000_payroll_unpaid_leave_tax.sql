-- Payroll: tax and employer costs on pay after unpaid leave; payslips notice leave that is cancelled or changed.

-- 1) SDL, ETI and the minimum wage check use pay after unpaid leave (gross less the "Unpaid leave" lines).
DO $mig$
DECLARE d text; v_old text := 'v_gross numeric := greatest(0, coalesce(NEW.gross_pay, 0));';
BEGIN
  d := pg_get_functiondef('public._payslip_employer_costs'::regproc);
  IF position(v_old IN d) = 0 THEN RAISE EXCEPTION '_payslip_employer_costs is not the expected version'; END IF;
  d := replace(d, v_old, 'v_gross numeric := greatest(0, coalesce(NEW.gross_pay, 0) - coalesce((SELECT sum((x->>''amount'')::numeric) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(NEW.deductions_breakdown) = ''array'' THEN NEW.deductions_breakdown ELSE ''[]''::jsonb END) x WHERE lower(trim(x->>''label'')) LIKE ''unpaid leave%''), 0));');
  EXECUTE d;
END $mig$;

-- 2) Leave requests remember when they last changed (approved, declined, cancelled, dates or type changed).
ALTER TABLE public.leave_requests ADD COLUMN IF NOT EXISTS changed_at timestamptz;
CREATE OR REPLACE FUNCTION public._leave_requests_changed_at()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN
  IF TG_OP = 'INSERT'
     OR NEW.status IS DISTINCT FROM OLD.status OR NEW.start_date IS DISTINCT FROM OLD.start_date
     OR NEW.end_date IS DISTINCT FROM OLD.end_date OR NEW.leave_type IS DISTINCT FROM OLD.leave_type
     OR NEW.half_day_start IS DISTINCT FROM OLD.half_day_start OR NEW.half_day_end IS DISTINCT FROM OLD.half_day_end THEN
    NEW.changed_at := now();
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_leave_requests_changed_at ON public.leave_requests;
CREATE TRIGGER trg_leave_requests_changed_at BEFORE INSERT OR UPDATE ON public.leave_requests
  FOR EACH ROW EXECUTE FUNCTION public._leave_requests_changed_at();

-- 3) Pending payslips are refreshed when leave in their month changed.
DO $mig$
DECLARE d text; v_old text := '(SELECT max(greatest(lr.decided_at, lr.created_at)) FROM public.leave_requests lr';
BEGIN
  d := pg_get_functiondef('public.payroll_attendance_changes(uuid, date)'::regprocedure);
  IF position(v_old IN d) = 0 THEN RAISE EXCEPTION 'payroll_attendance_changes is not the expected version'; END IF;
  d := replace(d, v_old, '(SELECT max(greatest(lr.decided_at, lr.created_at, lr.changed_at)) FROM public.leave_requests lr');
  EXECUTE d;
END $mig$;
