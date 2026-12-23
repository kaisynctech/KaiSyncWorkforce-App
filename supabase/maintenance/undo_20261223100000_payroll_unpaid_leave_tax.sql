-- Undo: SDL/ETI on gross again; payslips no longer use leave changed_at.
DO $mig$
DECLARE d text; v_new text := 'v_gross numeric := greatest(0, coalesce(NEW.gross_pay, 0) - coalesce((SELECT sum((x->>''amount'')::numeric) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(NEW.deductions_breakdown) = ''array'' THEN NEW.deductions_breakdown ELSE ''[]''::jsonb END) x WHERE lower(trim(x->>''label'')) LIKE ''unpaid leave%''), 0));';
BEGIN
  d := pg_get_functiondef('public._payslip_employer_costs'::regproc);
  IF position(v_new IN d) = 0 THEN RAISE EXCEPTION '_payslip_employer_costs is not the expected version'; END IF;
  EXECUTE replace(d, v_new, 'v_gross numeric := greatest(0, coalesce(NEW.gross_pay, 0));');
END $mig$;
DO $mig$
DECLARE d text;
BEGIN
  d := pg_get_functiondef('public.payroll_attendance_changes(uuid, date)'::regprocedure);
  EXECUTE replace(d, '(SELECT max(greatest(lr.decided_at, lr.created_at, lr.changed_at)) FROM public.leave_requests lr', '(SELECT max(greatest(lr.decided_at, lr.created_at)) FROM public.leave_requests lr');
END $mig$;
DROP TRIGGER IF EXISTS trg_leave_requests_changed_at ON public.leave_requests;
DROP FUNCTION IF EXISTS public._leave_requests_changed_at();
ALTER TABLE public.leave_requests DROP COLUMN IF EXISTS changed_at;
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261223100000';
