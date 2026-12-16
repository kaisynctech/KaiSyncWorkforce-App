-- HR sets each employee's leave days left (and when annual leave expires).
-- Once HR has set a balance, approving leave takes the days off it, and un-approving puts them back,
-- so the payslip, the employee page and the worker's payslip all show the same number.

ALTER TABLE public.employees
  ADD COLUMN IF NOT EXISTS paid_leave_expires_on date,
  ADD COLUMN IF NOT EXISTS paid_leave_set_at timestamptz,
  ADD COLUMN IF NOT EXISTS sick_leave_set_at timestamptz;

COMMENT ON COLUMN public.employees.paid_leave_expires_on IS 'Date the annual leave days left expire (set by HR).';
COMMENT ON COLUMN public.employees.paid_leave_set_at IS 'When HR last set paid_leave_balance. Leave approved after this is taken off it.';
COMMENT ON COLUMN public.employees.sick_leave_set_at IS 'When HR last set sick_leave_balance. Leave approved after this is taken off it.';

GRANT SELECT (paid_leave_expires_on, paid_leave_set_at, sick_leave_set_at) ON TABLE public.employees TO authenticated;

-- HR saves days left (null clears it, so the calculated figure is used again) and the expiry date.
CREATE OR REPLACE FUNCTION public.hr_set_employee_leave_left(
  p_employee_id uuid, p_kind text, p_days numeric, p_expires_on date DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_company uuid;
BEGIN
  SELECT company_id INTO v_company FROM public.employees WHERE id = p_employee_id;
  IF v_company IS NULL THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF auth.uid() IS NULL OR NOT public.role_is_hr_or_above(public.get_my_role(v_company)) THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  IF p_days IS NOT NULL AND (p_days < 0 OR p_days > 366) THEN RAISE EXCEPTION 'Days left must be between 0 and 366'; END IF;
  IF p_kind = 'annual' THEN
    UPDATE public.employees
       SET paid_leave_balance = round(p_days, 2),
           paid_leave_set_at = CASE WHEN p_days IS NULL THEN NULL ELSE now() END,
           paid_leave_expires_on = p_expires_on
     WHERE id = p_employee_id;
  ELSIF p_kind = 'sick' THEN
    UPDATE public.employees
       SET sick_leave_balance = round(p_days, 2),
           sick_leave_set_at = CASE WHEN p_days IS NULL THEN NULL ELSE now() END
     WHERE id = p_employee_id;
  ELSE
    RAISE EXCEPTION 'Unknown leave kind';
  END IF;
END $$;
REVOKE EXECUTE ON FUNCTION public.hr_set_employee_leave_left(uuid, text, numeric, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hr_set_employee_leave_left(uuid, text, numeric, date) TO authenticated;

-- Approving / un-approving Annual or Sick leave moves the HR-set balance.
CREATE OR REPLACE FUNCTION public._leave_request_moves_balance()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_old numeric := 0; v_new numeric := 0; v_emp uuid; v_type text;
BEGIN
  -- Days that counted before this change (approved after HR set the balance) …
  IF TG_OP IN ('UPDATE', 'DELETE') AND OLD.status = 'approved' THEN
    v_old := coalesce(OLD.total_days, 0);
  END IF;
  -- … and days that count after it.
  IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.status = 'approved' THEN
    v_new := coalesce(NEW.total_days, 0);
  END IF;
  v_emp := CASE WHEN TG_OP = 'DELETE' THEN OLD.employee_id ELSE NEW.employee_id END;

  -- Take back what the old row used (only if it was taken off after HR set the balance).
  IF v_old > 0 THEN
    v_type := lower(trim(OLD.leave_type));
    IF v_type = 'annual leave' THEN
      UPDATE public.employees SET paid_leave_balance = paid_leave_balance + v_old
       WHERE id = OLD.employee_id AND paid_leave_balance IS NOT NULL AND paid_leave_set_at IS NOT NULL
         AND coalesce(OLD.decided_at, OLD.created_at) >= paid_leave_set_at;
    ELSIF v_type = 'sick leave' THEN
      UPDATE public.employees SET sick_leave_balance = sick_leave_balance + v_old
       WHERE id = OLD.employee_id AND sick_leave_balance IS NOT NULL AND sick_leave_set_at IS NOT NULL
         AND coalesce(OLD.decided_at, OLD.created_at) >= sick_leave_set_at;
    END IF;
  END IF;
  -- Take off what the new row uses.
  IF v_new > 0 THEN
    v_type := lower(trim(NEW.leave_type));
    IF v_type = 'annual leave' THEN
      UPDATE public.employees SET paid_leave_balance = paid_leave_balance - v_new
       WHERE id = v_emp AND paid_leave_balance IS NOT NULL AND paid_leave_set_at IS NOT NULL
         AND coalesce(NEW.decided_at, now()) >= paid_leave_set_at;
    ELSIF v_type = 'sick leave' THEN
      UPDATE public.employees SET sick_leave_balance = sick_leave_balance - v_new
       WHERE id = v_emp AND sick_leave_balance IS NOT NULL AND sick_leave_set_at IS NOT NULL
         AND coalesce(NEW.decided_at, now()) >= sick_leave_set_at;
    END IF;
  END IF;
  RETURN NULL;
END $$;
REVOKE EXECUTE ON FUNCTION public._leave_request_moves_balance() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_leave_request_moves_balance ON public.leave_requests;
CREATE TRIGGER trg_leave_request_moves_balance
  AFTER INSERT OR UPDATE OF status, total_days, leave_type OR DELETE ON public.leave_requests
  FOR EACH ROW EXECUTE FUNCTION public._leave_request_moves_balance();
