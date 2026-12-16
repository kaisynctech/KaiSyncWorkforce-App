-- UNDO for 20261216090000_employee_leave_left: stops approvals moving the balance and removes the expiry date.
-- The typed days-left figures (paid_leave_balance, sick_leave_balance) stay as they are now.
BEGIN;
DROP TRIGGER IF EXISTS trg_leave_request_moves_balance ON public.leave_requests;
DROP FUNCTION IF EXISTS public._leave_request_moves_balance();
DROP FUNCTION IF EXISTS public.hr_set_employee_leave_left(uuid, text, numeric, date);
ALTER TABLE public.employees DROP COLUMN IF EXISTS paid_leave_expires_on,
  DROP COLUMN IF EXISTS paid_leave_set_at, DROP COLUMN IF EXISTS sick_leave_set_at;
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261216090000';
COMMIT;
