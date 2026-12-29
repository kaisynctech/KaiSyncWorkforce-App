-- UNDO of 20261229130000_employee_clock_required_volatile.sql (puts back STABLE, as created earlier on 29 Dec 2026).
ALTER FUNCTION public.employee_clock_required(uuid, uuid, text) STABLE;
